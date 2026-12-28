//! A receiver cannot speak the Kava API. This disposable socket accepts just
//! the receiver address, one random path, and one byte range at a time.
use super::{matches_secret, Lease};
use hyper::{
    body::{Body, Bytes, Frame, Incoming},
    header::{AUTHORIZATION, COOKIE, HOST, RANGE},
    server::conn::http1,
    service::service_fn,
    Method, Request, Response,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{
    convert::Infallible,
    future::Future,
    io,
    pin::Pin,
    sync::Arc,
    task::{ready, Context, Poll},
    time::Duration,
};
use tokio::{
    net::TcpListener,
    sync::{watch, Semaphore},
    task::{JoinHandle, JoinSet},
};

pub(super) async fn serve(tcp: TcpListener, lease: Arc<Lease>, mut canceled: watch::Receiver<()>) {
    let mut readers = JoinSet::new();
    let slots = Arc::new(Semaphore::new(4));
    let monitor = async {
        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            if !matches!(
                tokio::time::timeout(Duration::from_secs(3), lease.check()).await,
                Ok(Ok(()))
            ) {
                break;
            }
        }
    };
    tokio::pin!(monitor);
    loop {
        tokio::select! {
            biased;
            _ = canceled.changed() => break,
            _ = &mut monitor => break,
            _ = readers.join_next(), if !readers.is_empty() => (),
            incoming = tcp.accept() => {
                let Ok((socket, peer)) = incoming else { break };
                if !lease.live() { break; }
                let std::net::IpAddr::V4(ip)=peer.ip() else {continue;};
                if !lease.accepts(ip) || readers.len() >= 4 { continue; }
                let current = lease.clone();
                let capacity = slots.clone();
                readers.spawn(async move {
                    let handler = service_fn(move |request| {
                        let item = current.clone();
                        let slots = capacity.clone();
                        async move { Ok::<_,Infallible>(reply(item,slots,ip,request).await) }
                    });
                    // Never log a request URI, header, token or client error.
                    let _ = http1::Builder::new()
                        .timer(TokioTimer::new())
                        .header_read_timeout(Duration::from_secs(5))
                        .keep_alive(false)
                        .max_buf_size(16 * 1024)
                        .serve_connection(TokioIo::new(socket),handler)
                        .await;
                });
            }
        }
    }
    // Dropping the set aborts existing downloads, including a stalled receiver.
}

fn single_range(header: &str, length: u64) -> Option<(u64, u64)> {
    let (unit, pair) = header.split_once('=')?;
    if !unit.eq_ignore_ascii_case("bytes") || length == 0 {
        return None;
    }
    let (left, right) = pair.split_once('-')?;
    let number = |text: &str| {
        if text.bytes().all(|b| b.is_ascii_digit()) {
            text.parse::<u64>().ok()
        } else {
            None
        }
    };
    if left.is_empty() {
        let suffix = number(right)?;
        return (suffix > 0).then_some((length.saturating_sub(suffix), length - 1));
    }
    let first = number(left)?;
    let last = if right.is_empty() {
        length - 1
    } else {
        number(right)?.min(length - 1)
    };
    (first <= last).then_some((first, last))
}

fn headers(code: u16) -> hyper::http::response::Builder {
    Response::builder()
        .status(code)
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        .header(
            "Access-Control-Allow-Headers",
            "Range, Content-Type, Accept-Encoding",
        )
        .header(
            "Access-Control-Expose-Headers",
            "Accept-Ranges, Content-Range, Content-Length",
        )
}
fn empty(builder: hyper::http::response::Builder) -> Response<Stream> {
    builder.body(Stream(None)).expect("static Cast headers")
}

async fn reply(
    lease: Arc<Lease>,
    slots: Arc<Semaphore>,
    peer: std::net::Ipv4Addr,
    req: Request<Incoming>,
) -> Response<Stream> {
    let (parts, _) = req.into_parts();
    let path = parts.uri.path().strip_prefix('/').unwrap_or_default();
    if parts.uri.authority().is_some()
        || parts.uri.query().is_some()
        || parts.headers.get_all(HOST).iter().count() != 1
        || !parts
            .headers
            .get(HOST)
            .is_some_and(|h| h == lease.host.as_str())
        || parts.headers.contains_key(AUTHORIZATION)
        || parts.headers.contains_key(COOKIE)
        || !matches_secret(&lease.token_proof, path)
    {
        return empty(headers(404));
    }
    match parts.method {
        Method::OPTIONS => {
            return empty(headers(204).header("Access-Control-Allow-Private-Network", "true"))
        }
        Method::GET | Method::HEAD => (),
        _ => return empty(headers(405).header("Allow", "GET, HEAD, OPTIONS")),
    }
    let size = lease.clip.length;
    let range = parts.headers.get(RANGE);
    let (first, last) = if let Some(raw) = range {
        let pair = raw
            .to_str()
            .ok()
            .and_then(|r| single_range(r, size))
            .filter(|_| parts.headers.get_all(RANGE).iter().count() == 1);
        let Some(pair) = pair else {
            return empty(headers(416).header("Content-Range", format!("bytes */{size}")));
        };
        pair
    } else {
        (0, size - 1)
    };
    if lease.check().await.is_err() {
        return empty(headers(410));
    }
    if !lease.claim(peer) {
        return empty(headers(404));
    }
    let builder = if range.is_some() {
        headers(206).header("Content-Range", format!("bytes {first}-{last}/{size}"))
    } else {
        headers(200)
    }
    .header("Accept-Ranges", "bytes")
    .header("Content-Type", lease.clip.mime)
    .header("Content-Length", last - first + 1);
    if parts.method == Method::HEAD {
        return empty(builder);
    }
    builder
        .body(Stream(Some(Reader {
            lease,
            slots,
            next: first,
            last,
            job: None,
        })))
        .expect("bounded Cast headers")
}

struct Reader {
    lease: Arc<Lease>,
    slots: Arc<Semaphore>,
    next: u64,
    last: u64,
    job: Option<JoinHandle<Result<Vec<u8>, u16>>>,
}

// Read at most one block ahead. A dropped connection may still have a single
// blocking read in progress, so its permit is owned by that read itself.
struct Stream(Option<Reader>);
impl Body for Stream {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<io::Result<Frame<Bytes>>>> {
        let fail = || Poll::Ready(Some(Err(io::ErrorKind::ConnectionAborted.into())));
        let Some(reader) = self.0.as_mut() else {
            return Poll::Ready(None);
        };
        if reader.next > reader.last {
            return Poll::Ready(None);
        }
        if !reader.lease.live() {
            return fail();
        }
        if reader.job.is_none() {
            let Ok(slot) = reader.slots.clone().try_acquire_owned() else {
                return fail();
            };
            let lease = reader.lease.clone();
            let first = reader.next;
            let count = (reader.last - first + 1).min(512 * 1024) as usize;
            reader.job = Some(tokio::task::spawn_blocking(move || {
                let _slot = slot;
                lease.clip.read(first, count)
            }));
        }
        let job = reader.job.as_mut().expect("one active read");
        let result = ready!(Pin::new(job).poll(cx));
        reader.job = None;
        let Ok(Ok(bytes)) = result else {
            return fail();
        };
        if !reader.lease.live() {
            return fail();
        }
        reader.next += bytes.len() as u64;
        Poll::Ready(Some(Ok(Frame::data(Bytes::from(bytes)))))
    }

    fn is_end_stream(&self) -> bool {
        self.0.as_ref().is_none_or(|r| r.next > r.last)
    }
}

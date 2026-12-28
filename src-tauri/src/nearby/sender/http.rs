//! One per-session loopback origin. No directory serving, LAN requests, CORS,
//! arbitrary navigation, stored credentials, or path/query logging.
use super::{Request, Session};
use crate::nearby::protocol::matches_secret;
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    header,
    server::conn::http1,
    service::service_fn,
    Method, Response,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{convert::Infallible, sync::Arc, time::Duration};
use tokio::{net::TcpListener, task::JoinSet, time::timeout};

type Reply = Response<Full<Bytes>>;

pub(super) async fn serve(tcp: TcpListener, session: Arc<Session>) {
    let mut tasks = JoinSet::new();
    let mut monitor = tokio::time::interval(Duration::from_millis(250));
    loop {
        tokio::select! {
            biased;
            _=monitor.tick()=>if session.ended(){break},
            _=tasks.join_next(), if !tasks.is_empty()=>(),
            incoming=tcp.accept()=>{
                let Ok((socket,addr))=incoming else{session.finish(super::Reason::Error,None);break};
                if !addr.ip().is_loopback() || tasks.len()>=12{continue}
                let current=session.clone();
                tasks.spawn(async move{
                    let service=service_fn(move |req|{
                        let session=current.clone();
                        async move{Ok::<_,Infallible>(reply(session,req).await)}
                    });
                    let _=http1::Builder::new().timer(TokioTimer::new())
                        .header_read_timeout(Duration::from_secs(4)).max_buf_size(16*1024)
                        .keep_alive(false).serve_connection(TokioIo::new(socket),service).await;
                });
            }
        }
    }
    drop(tcp);
    // Finish the outstanding stop response without keeping a listener open.
    let _ = timeout(Duration::from_secs(2), async {
        while tasks.join_next().await.is_some() {}
    })
    .await;
}

fn send(code: u16, mime: &'static str, data: impl Into<Bytes>) -> Reply {
    Response::builder().status(code).header(header::CONTENT_TYPE,mime)
        .header("Cache-Control","no-store")
        .header("Referrer-Policy","no-referrer")
        .header("Content-Security-Policy",concat!(
            "upgrade-insecure-requests; default-src 'none'; script-src 'self' https://www.gstatic.com; ",
            "connect-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"))
        .header("X-Content-Type-Options","nosniff")
        .header("Cross-Origin-Resource-Policy","same-origin")
        .body(Full::new(data.into())).expect("static controller headers")
}

fn reject(code: u16) -> Reply {
    send(code, "text/plain", "")
}

async fn reply(session: Arc<Session>, input: hyper::Request<Incoming>) -> Reply {
    let (parts, body) = input.into_parts();
    let single = |name: &'static str| {
        let mut items = parts.headers.get_all(name).iter();
        let value = items.next()?.to_str().ok()?;
        items.next().is_none().then_some(value)
    };
    if parts.uri.authority().is_some()
        || parts.uri.query().is_some()
        || single("host") != session.origin.strip_prefix("http://")
        || parts.headers.contains_key(header::AUTHORIZATION)
    {
        return reject(404);
    }
    match (parts.method, parts.uri.path()) {
        (Method::GET, "/") => {
            return send(
                200,
                "text/html; charset=utf-8",
                include_str!("web/index.html"),
            )
        }
        (Method::GET, "/sender.js") => {
            return send(
                200,
                "text/javascript; charset=utf-8",
                include_str!("web/sender.js"),
            )
        }
        (Method::GET, "/sender.css") => {
            return send(
                200,
                "text/css; charset=utf-8",
                include_str!("web/sender.css"),
            )
        }
        (Method::POST, "/control") => (),
        _ => return reject(404),
    }
    if single("origin") != Some(session.origin.as_str())
        || single("sec-fetch-site") != Some("same-origin")
        || single("content-type") != Some("application/json")
        || !single("x-kava-cast").is_some_and(|v| matches_secret(&session.proof, v))
    {
        return reject(403);
    }
    let Ok(Ok(data)) = timeout(Duration::from_secs(2), Limited::new(body, 1024).collect()).await
    else {
        return reject(413);
    };
    let Ok(action) = serde_json::from_slice::<Request>(&data.to_bytes()) else {
        return reject(400);
    };
    match session.handle(action).await {
        Ok(value) => send(200, "application/json", value.to_string()),
        Err(code) => reject(code),
    }
}

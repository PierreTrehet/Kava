//! One owner of the synchronous named pipe. Batch related properties in a
//! single write and keep an unresponsive mpv off the async runtime.
use std::{
    io::{BufRead, BufReader, Read, Write},
    sync::mpsc::{self, SyncSender},
    thread,
    time::Duration,
};

use anyhow::{ensure, Context, Result};
use serde_json::Value;

struct Request {
    messages: Vec<Value>,
    reply: SyncSender<Result<Vec<Value>>>,
}

pub(super) struct Transport {
    requests: SyncSender<Request>,
}

impl Transport {
    pub(super) fn new(
        reader: impl Read + Send + 'static,
        writer: impl Write + Send + 'static,
    ) -> Result<Self> {
        let (requests, incoming) = mpsc::sync_channel::<Request>(1);
        thread::Builder::new()
            .name("kava-mpv".into())
            .spawn(move || {
                let mut reader = BufReader::new(reader);
                let mut writer = writer;
                let mut id = 0;
                for request in incoming {
                    let response = exchange(&mut reader, &mut writer, &mut id, request.messages);
                    let failed = response.is_err();
                    if request.reply.send(response).is_err() || failed {
                        break;
                    }
                }
            })?;
        Ok(Self { requests })
    }

    pub(super) fn request(&self, messages: Vec<Value>, timeout: Duration) -> Result<Vec<Value>> {
        let (reply, rx) = mpsc::sync_channel(1);
        self.requests
            .try_send(Request { messages, reply })
            .map_err(|_| anyhow::anyhow!("Canal mpv indisponible"))?;
        rx.recv_timeout(timeout).context("mpv ne répond pas")?
    }
}

fn exchange(
    reader: &mut impl BufRead,
    writer: &mut impl Write,
    id: &mut u64,
    messages: Vec<Value>,
) -> Result<Vec<Value>> {
    let first = *id + 1;
    let count = messages.len();
    let mut batch = Vec::with_capacity(count * 96);
    for mut message in messages {
        *id += 1;
        message["request_id"] = Value::from(*id);
        serde_json::to_writer(&mut batch, &message)?;
        batch.push(b'\n');
    }
    writer.write_all(&batch)?;
    writer.flush()?;

    let mut responses = vec![Value::Null; count];
    let mut pending = count;
    let mut line = Vec::new();
    while pending != 0 {
        line.clear();
        let n = (&mut *reader).take(1 << 20).read_until(b'\n', &mut line)?;
        ensure!(
            n > 0 && line.last() == Some(&b'\n'),
            "Réponse mpv incomplète"
        );
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let value: Value = serde_json::from_slice(&line)?;
        // Events can arrive between replies. A late or repeated reply must
        // never count as the next property.
        let Some(token) = value["request_id"]
            .as_u64()
            .filter(|n| (first..=*id).contains(n))
        else {
            continue;
        };
        let slot = &mut responses[(token - first) as usize];
        if slot.is_null() {
            *slot = value;
            pending -= 1;
        }
    }
    Ok(responses)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;

    #[test]
    fn a_snapshot_matches_responses_even_with_events_and_duplicates() -> Result<()> {
        let pipe = Transport::new(
            Cursor::new(concat!(
                "{\"event\":\"file-loaded\"}\n",
                "{\"request_id\":2,\"data\":60}\n",
                "{\"request_id\":2,\"data\":100}\n",
                "{\"request_id\":1,\"data\":7}\n",
                "{\"request_id\":1,\"data\":12}\n",
                "{\"request_id\":3,\"data\":true}\n",
            )),
            std::io::sink(),
        )?;
        let timeout = Duration::from_secs(2);
        let replies = pipe.request(
            vec![
                json!({"command":["get_property","time-pos"]}),
                json!({"command":["get_property","duration"]}),
            ],
            timeout,
        )?;
        assert_eq!(replies[0]["data"], 7);
        assert_eq!(replies[1]["data"], 60);
        let next = pipe.request(vec![json!({"command":["get_property","pause"]})], timeout)?;
        assert_eq!(next[0]["data"], true);
        Ok(())
    }

    #[test]
    fn a_stalled_or_broken_player_returns_control() -> Result<()> {
        struct Stall(mpsc::Receiver<()>);
        impl Read for Stall {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                let _ = self.0.recv();
                Ok(0)
            }
        }
        let (tx, rx) = mpsc::channel();
        let pipe = Transport::new(Stall(rx), std::io::sink())?;
        assert!(pipe
            .request(vec![json!({})], Duration::from_millis(25))
            .is_err());
        drop(tx);
        let closed = Transport::new(std::io::empty(), std::io::sink())?;
        assert!(closed
            .request(vec![json!({})], Duration::from_secs(2))
            .is_err());
        Ok(())
    }
}

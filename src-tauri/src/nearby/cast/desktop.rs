//! Shared validation and short-lived media socket for the Windows Web Sender.
use super::*;
use crate::nearby::catalog;

impl Clip {
    pub(super) fn inspect(
        item: &Resource,
        state: &AppState,
    ) -> HttpResult<(Handle, &'static str, u64)> {
        let mut file = Self::local(item, state)?;
        let mut head = [0u8; 12];
        file.read_exact(&mut head).map_err(|_| 415u16)?;
        let kind = item.local.kind.as_str();
        let ext = item.format.as_str();
        let valid = match (kind, ext) {
            ("video", "mp4" | "m4v") | ("audio", "m4a" | "m4b") => &head[4..8] == b"ftyp",
            ("video", "webm") => head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
            ("audio", "mp3") => {
                head.starts_with(b"ID3") || head[0] == 0xff && head[1] & 0xe6 == 0xe2
            }
            ("audio", "aac") => head[0] == 0xff && head[1] & 0xf6 == 0xf0,
            ("audio", "flac") => head.starts_with(b"fLaC"),
            ("audio", "wav") => head.starts_with(b"RIFF") && &head[8..] == b"WAVE",
            ("audio", "ogg" | "opus") => head.starts_with(b"OggS"),
            _ => false,
        };
        if !valid {
            return Err(415);
        }
        let mime = media_mime(kind, ext).ok_or(415u16)?;
        Ok((Handle::from_file(file).map_err(|_| GONE)?, mime, item.size))
    }

    // Resolve a library ID locally, never a path or a URL supplied by a browser.
    pub(in crate::nearby) fn desktop(
        state: AppState,
        id: &str,
        discreet: bool,
    ) -> HttpResult<(Self, String, String)> {
        let entry = catalog::library(&state)
            .map_err(|_| 503u16)?
            .remove(id)
            .ok_or(404u16)?;
        let title = if discreet || entry.title.is_empty() {
            "Kava".into()
        } else {
            entry.title.clone()
        };
        let kind = entry.kind.clone();
        let item = Resource::for_desktop_cast(entry);
        let (identity, mime, length) = Self::inspect(&item, &state)?;
        let clip = Self {
            state,
            permission: Permission::Desktop(Box::new(item)),
            identity,
            mime,
            length,
        };
        Ok((clip, title, kind))
    }

    pub(in crate::nearby) async fn publish(
        self,
        lan: Arc<Lan>,
    ) -> HttpResult<(Active, String, &'static str)> {
        let mime = self.mime;
        let tcp = TcpListener::bind((lan.host, 0)).await.map_err(|_| 503u16)?;
        let address = tcp.local_addr().map_err(|_| 503u16)?;
        if address.port() < 1024 {
            return Err(503);
        }
        let token = format!("{}{}", fresh_id(), fresh_id());
        let lease = Arc::new(Lease {
            clip: self,
            lan,
            phone: None,
            receiver: Mutex::new(None),
            host: address.to_string(),
            session: fresh_id(),
            token_proof: proof(&token),
            // The receiver may need more than one heartbeat to load the file.
            expires: Mutex::new(Deadline::after(32)),
        });
        lease.check().await?;
        let (stop, canceled) = watch::channel(());
        let active = Active {
            lease: lease.clone(),
            _stop: stop,
        };
        tokio::spawn(async move {
            http::serve(tcp, lease.clone(), canceled).await;
            lease.expires.lock().wall = 0;
        });
        Ok((active, format!("http://{address}/{token}"), mime))
    }
}

impl Active {
    #[cfg(test)]
    pub(in crate::nearby) fn receiver_for_test(&self) -> Option<Ipv4Addr> {
        *self.lease.receiver.lock()
    }

    pub(in crate::nearby) fn live(&self) -> bool {
        self.lease.live()
    }

    pub(in crate::nearby) fn renew(&self) -> bool {
        let mut expires = self.lease.expires.lock();
        if expires.past() {
            return false;
        }
        *expires = Deadline::new();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_first_receiver_on_the_chosen_lan_can_claim_the_grant() {
        let net = Lan {
            host: Ipv4Addr::new(10, 0, 0, 12),
            mask: Ipv4Addr::new(255, 255, 255, 0),
            adapter: String::from("test"),
        };
        for reject in [
            "10.0.0.0",
            "10.0.0.255",
            "10.0.0.12",
            "10.1.0.23",
            "127.0.0.1",
            "8.8.8.8",
        ] {
            assert!(!net.permits(reject.parse().unwrap()));
        }
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::from_database(crate::db::Database::open_in(dir.path()).unwrap());
        let audio = dir.path().join("test.mp3");
        std::fs::write(&audio, b"ID3\x04\x00\x00\x00\x00\x00\x00\xff\xfb\x92\x00").unwrap();
        state
            .sync_library_cache(&[catalog::fixture("song", &audio, "Essai")], &[])
            .unwrap();
        let lease = Lease {
            clip: Clip::desktop(state, "song", false).unwrap().0,
            lan: Arc::new(net),
            phone: None,
            receiver: Mutex::new(None),
            host: String::new(),
            session: fresh_id(),
            token_proof: String::new(),
            expires: Mutex::new(Deadline::new()),
        };
        let primary = Ipv4Addr::new(10, 0, 0, 4);
        let other = Ipv4Addr::new(10, 0, 0, 5);
        assert!(lease.accepts(primary) && lease.accepts(other));
        assert!(!lease.claim(Ipv4Addr::new(10, 0, 1, 8)));
        assert!(lease.claim(primary) && lease.claim(primary));
        assert!(!lease.claim(other) && !lease.accepts(other));
        assert_eq!(*lease.receiver.lock(), Some(primary));
    }
}

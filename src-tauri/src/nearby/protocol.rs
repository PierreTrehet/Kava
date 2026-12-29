#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_stream_validates_the_page_and_selector_together() {
        let base = "https://example.org/clip";
        assert_eq!(stream_page(base, None, None).as_deref(), Some(base));
        for page in [
            "http://example.org/clip",
            "https://10.0.0.2/clip",
            "https://example.org/c?token=priv",
            "https://example.org/c#kava-story=abc",
            "https://example.org/path%2Fsecret",
            "https://www.instagram.com/stories/highlights/22/",
        ] {
            assert_eq!(stream_page(page, None, None), None);
        }
        assert_eq!(stream_page(base, Some(2), None), None);
        assert_eq!(stream_page(base, Some(0), Some("valid")), None);
        assert_eq!(stream_page(base, None, Some("kava-html5-v1-bad")), None);
        assert_eq!(stream_page(base, Some(2), Some("mixed/secret")), None);
        assert_eq!(
            stream_page(base, Some(2), Some("B_1-2")).as_deref(),
            Some(base)
        );
        let collection = "https://www.instagram.com/stories/highlights/22/#kava-story=abc";
        assert!(stream_page(collection, None, None).is_some());
        assert!(stream_page(collection, Some(2), Some("def")).is_none());
    }

    #[test]
    fn shared_labels_reject_even_encoded_private_titles() {
        let labels: serde_json::Value =
            serde_json::from_str(include_str!("../../../shared/kava-labels.fixture.json")).unwrap();
        for field in ["private", "public"] {
            for item in labels[field].as_array().unwrap() {
                let text = item.as_str().unwrap();
                let expected = if field == "private" { "" } else { text };
                assert_eq!(public_text(text, 240), expected, "{text}");
            }
        }
    }

    #[test]
    fn range_protects_version_and_offsets_on_resume() {
        assert_eq!(
            byte_range("bytes=1048576-1048578", "\"v1\"", "v1", 1_048_579),
            Ok((1_048_576, 3))
        );
        assert!(byte_range("bytes=1-4", "\"stale\"", "v2", 8).is_err());
        for bad in [
            "bytes=10-5",
            "bytes=0-100",
            "bytes=0-1,3-6",
            "bytes=8-",
            "bytes=-1",
            "bytes=0-18446744073709551615",
        ] {
            assert!(byte_range(bad, "\"v2\"", "v2", 8).is_err());
        }
    }

    #[test]
    fn one_time_invitation_requires_pc_approval_and_matching_phone() {
        let mut invite = Invitation::new(1000);
        let secret = "a".repeat(64);
        let request = PairRequest {
            token: invite.token.clone(),
            name: "Android".into(),
            proof: proof(&secret),
            remember: true,
        };
        let pending = invite.request(request.clone(), 1001).unwrap();
        assert!(invite.request(request, 1002).is_err());
        assert!(invite.confirm(&secret, 1003).is_err());
        assert!(invite.decide("different-request", true, 1004).is_err());
        invite.decide(&pending.id, true, 1005).unwrap();
        assert!(invite.confirm(&"b".repeat(64), 1006).is_err());
        assert_eq!(invite.confirm(&secret, 1007).unwrap().id, pending.id);
        assert!(invite.confirm(&secret, 1008).is_err());
    }

    #[test]
    fn expired_or_rejected_invite_never_accepts_a_confirmation() {
        let mut invite = Invitation::new(10);
        let secret = "3".repeat(64);
        let request = PairRequest {
            token: invite.manual.clone(),
            name: "Android".into(),
            proof: proof(&secret),
            remember: false,
        };
        let mut expired = invite.clone();
        assert!(expired.request(request.clone(), expired.expires).is_err());
        let pending = invite.request(request, 11).unwrap();
        invite.decide(&pending.id, false, 12).unwrap();
        assert!(invite.confirm(&secret, 13).is_err());
        assert!(invite.decide(&pending.id, true, 14).is_err());
    }

    #[test]
    fn local_network_only_and_no_private_labels() {
        for ip in ["10.0.2.2", "192.168.1.18", "172.16.1.23"] {
            assert!(is_private(ip.parse().unwrap()));
        }
        for ip in [
            "127.0.0.1",
            "0.0.0.0",
            "1.1.1.1",
            "224.0.0.251",
            "172.32.0.1",
        ] {
            assert!(!is_private(ip.parse().unwrap()));
        }
        for label in [
            "https://example.org/s?id=secret",
            "C:\\Users\\person\\secret.mp3",
            "file:///private",
            "\\server\\folder",
            "Audio /storage/emulated/0/title.mp3",
            "Cookie: sid",
            "authorization: anything",
            "Access_token=1234",
            "password =test",
            "bearer 123",
            "www.example.org/song?id=123",
            "SessionID=abc",
            "Titre \u{202e}executable",
        ] {
            assert_eq!(public_text(label, 70), "");
        }
        for label in [
            "AC/DC",
            "Rock / Pop",
            "Cookies et thé",
            "عربي",
            "Morceau 2026",
        ] {
            assert_eq!(public_text(label, 70), label);
        }
    }
}
use std::net::Ipv4Addr;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use uuid::Uuid;

pub(super) const CHUNK: usize = 2 * 1024 * 1024;
pub(super) const MAX_ITEMS: usize = 12_000;
pub(super) const MAX_BYTES: u64 = 128 * 1024 * 1024 * 1024;
pub(super) const TTL: u64 = 120_000;
pub(super) type HttpResult<T> = Result<T, u16>;

pub(super) fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(super) fn is_private(ip: Ipv4Addr) -> bool {
    ip.is_private()
}

pub(super) fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut text = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(text, "{b:02x}");
    }
    text
}

pub(super) fn hash(bytes: impl AsRef<[u8]>) -> String {
    hex(&Sha256::digest(bytes.as_ref()))
}

pub(super) fn proof(secret: &str) -> String {
    hash(secret.as_bytes())
}

pub(super) fn digest_ok(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn matches_secret(saved: &str, presented: &str) -> bool {
    digest_ok(presented) && bool::from(saved.as_bytes().ct_eq(proof(presented).as_bytes()))
}

pub(super) fn fresh_id() -> String {
    Uuid::new_v4().simple().to_string()
}

// Titles may be generated from extractor diagnostics. Do not forward credentials,
// URLs or filesystem paths even if they have accidentally ended up in that field.
pub(super) fn public_text(input: &str, limit: usize) -> String {
    let text = input.trim();
    if crate::portable::private_label(text) {
        return String::new();
    }
    text.chars().take(limit).collect()
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PairRequest {
    pub token: String,
    pub name: String,
    pub proof: String,
    pub remember: bool,
}

#[derive(Clone, Serialize)]
pub(super) struct Pending {
    pub id: String,
    pub name: String,
    pub comparison: String,
    pub remember: bool,
    #[serde(skip)]
    pub proof: String,
    pub approved: bool,
}

#[derive(Clone)]
pub(super) struct Invitation {
    pub token: String,
    pub manual: String,
    pub expires: u64,
    pub pending: Option<Pending>,
    pub spent: bool,
    failures: u8,
}

impl Invitation {
    pub fn new(time: u64) -> Self {
        let random = Uuid::new_v4();
        let digits = u32::from_be_bytes(random.as_bytes()[..4].try_into().unwrap());
        Self {
            token: fresh_id(),
            manual: format!("{:08}", digits % 100_000_000),
            expires: time + TTL,
            pending: None,
            spent: false,
            failures: 0,
        }
    }

    pub fn valid(&self, time: u64) -> bool {
        time < self.expires && !self.spent
    }

    pub fn request(&mut self, request: PairRequest, time: u64) -> HttpResult<Pending> {
        if !self.valid(time) || self.pending.is_some() {
            return Err(410);
        }
        let supplied = request.token.as_bytes();
        if !bool::from(
            self.token.as_bytes().ct_eq(supplied) | self.manual.as_bytes().ct_eq(supplied),
        ) {
            self.failures += 1;
            self.spent = self.failures >= 5;
            return Err(403);
        }
        let name = public_text(&request.name, 48);
        if !digest_ok(&request.proof) || name.is_empty() {
            return Err(400);
        }
        let id = fresh_id();
        let comparison = hash(format!("KAVA1|{id}|{}", request.proof))[..8].to_ascii_uppercase();
        let pending = Pending {
            id,
            name,
            comparison,
            remember: request.remember,
            proof: request.proof,
            approved: false,
        };
        self.pending = Some(pending.clone());
        Ok(pending)
    }

    pub fn decide(&mut self, id: &str, accept: bool, time: u64) -> HttpResult<()> {
        if !self.valid(time) {
            return Err(410);
        }
        let phone = self.pending.as_mut().filter(|p| p.id == id).ok_or(409u16)?;
        phone.approved = accept;
        self.spent = !accept;
        Ok(())
    }

    pub fn confirm(&mut self, secret: &str, time: u64) -> HttpResult<Pending> {
        if !self.valid(time) {
            return Err(410);
        }
        let pending = self.pending.as_ref().ok_or(403u16)?;
        if !matches_secret(&pending.proof, secret) {
            return Err(403);
        }
        if !pending.approved {
            return Err(425);
        }
        self.spent = true;
        Ok(pending.clone())
    }
}

// Require the exact validator as well as a closed, single bounded range. Never fall
// back to 200 when a transfer resumes against a different version of a file.
pub(super) fn byte_range(
    raw: &str,
    validator: &str,
    version: &str,
    size: u64,
) -> HttpResult<(u64, usize)> {
    if validator != format!("\"{version}\"") {
        return Err(412);
    }
    let (start, end) = raw
        .strip_prefix("bytes=")
        .and_then(|r| r.split_once('-'))
        .ok_or(416u16)?;
    let parse = |s: &str| s.parse::<u64>().map_err(|_| 416u16);
    let (start, end) = (parse(start)?, parse(end)?);
    if start > end || end >= size || end - start >= CHUNK as u64 {
        return Err(416);
    }
    Ok((start, (end - start + 1) as usize))
}

pub(super) fn media_mime(kind: &str, ext: &str) -> Option<&'static str> {
    Some(match (kind, ext) {
        ("video", "mp4" | "m4v") => "video/mp4",
        ("video", "mov") => "video/quicktime",
        ("video", "webm") => "video/webm",
        ("video", "mkv") => "video/x-matroska",
        ("video", "avi") => "video/x-msvideo",
        ("video", "3gp") => "video/3gpp",
        ("video", "ts") => "video/mp2t",
        ("audio", "mp3") => "audio/mpeg",
        ("audio", "m4a" | "m4b") => "audio/mp4",
        ("audio", "wav") => "audio/wav",
        ("audio", "flac") => "audio/flac",
        ("audio", "aac") => "audio/aac",
        ("audio", "ogg" | "opus" | "oga") => "audio/ogg",
        _ => return None,
    })
}
// Match Android's NearbyItem.matchesDuration. A duration in whole seconds
// may be rounded by either extractor. A larger difference is a new edition.
pub(super) fn compatible_duration(a: u64, b: u64) -> bool {
    a == 0 || b == 0 || a.abs_diff(b) <= 2
}

// The sharing contract is deliberately narrower than a local bookmark. Query
// parameters are allowed by name, never by a guessed expiry time.
pub(super) fn public_link(raw: &str) -> Option<String> {
    let safe = crate::online::stable_url(raw).ok()?;
    let mut url = url::Url::parse(&safe).ok()?;
    let domain = url.domain()?.trim_end_matches('.');
    if url.scheme() != "https"
        || url.port().is_some()
        || !domain.contains('.')
        || !url.username().is_empty()
        || url.password().is_some()
        || safe.len() > 2048
        || domain.ends_with(".twimg.com")
        || domain.ends_with(".localdomain")
        || url.path().contains('%') && url.path().to_ascii_lowercase().contains("%2f")
    {
        return None;
    }
    let mut path = url.path().to_ascii_lowercase();
    for _ in 0..2 {
        if !path.contains('%') {
            break;
        }
        path = url::form_urlencoded::parse(format!("path={path}").as_bytes())
            .next()?
            .1
            .to_lowercase();
    }
    if path.split(['/', ';', '=']).any(|p| {
        p.len() > 200
            || matches!(
                p,
                "signature" | "token" | "session" | "auth" | "secret" | "access-key" | "access_key"
            )
    }) || path.chars().any(char::is_control)
    {
        return None;
    }
    if let Some(fragment) = url.fragment() {
        if !fragment.strip_prefix("kava-story=").is_some_and(|f| {
            (1..=11).contains(&f.len())
                && f.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        }) {
            return None;
        }
    }
    let mut kept = Vec::new();
    for (name, value) in url.query_pairs() {
        let key = name.to_ascii_lowercase();
        if matches!(key.as_str(), "si" | "feature" | "ref_src" | "ref_url") {
            continue;
        }
        if !matches!(
            key.as_str(),
            "id" | "v"
                | "list"
                | "index"
                | "t"
                | "video"
                | "video_id"
                | "track"
                | "item"
                | "page"
                | "p"
                | "episode"
                | "part"
                | "season"
                | "lang"
                | "start"
                | "end"
                | "time_continue"
        ) || value.is_empty()
            || value.len() > 140
            || !value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
        {
            return None;
        }
        kept.push((name.into_owned(), value.into_owned()));
    }
    url.set_query(None);
    if !kept.is_empty() {
        url.query_pairs_mut().extend_pairs(kept);
    }
    Some(url.into())
}

// The selector belongs to the public page. A position on its own must never
// pick a different player or an expiring story after the page is rearranged.
pub(crate) fn stream_page(raw: &str, part: Option<u32>, video_id: Option<&str>) -> Option<String> {
    let mut url = public_link(raw)?;
    // download_url normalizes story trays for the extractor and strips the
    // fragment. Preserve only the validated pinned shortcode across devices.
    if let Some((_, fragment)) = raw.split_once('#') {
        let code = fragment.strip_prefix("kava-story=")?;
        if !(1..=11).contains(&code.len())
            || !code
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return None;
        }
        url.truncate(url.find('#').unwrap_or(url.len()));
        url.push('#');
        url.push_str(fragment);
    }
    let parsed = url::Url::parse(&url).ok()?;
    if url.len() > 2048
        || (part.is_none()
            && parsed
                .domain()
                .is_some_and(|d| d == "youtube.com" || d.ends_with(".youtube.com"))
            && parsed.path().trim_end_matches('/') == "/playlist")
    {
        return None;
    }
    if part.is_some_and(|n| !(1..=1_000_000).contains(&n) || video_id.is_none())
        || video_id.is_some_and(|id| {
            id.is_empty()
                || id.len() > 120
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
                || (id.starts_with("kava-html5-") && !crate::media::html5::is_key(id))
        })
    {
        return None;
    }
    let pinned = url.split_once("#kava-story=").map(|(_, code)| code);
    if matches!(
        crate::instagram::media(&url),
        Some(crate::instagram::Media::Collection)
    ) {
        if let Some(code) = pinned {
            if !url.contains("/stories/highlights/") || video_id.is_some_and(|id| id != code) {
                return None;
            }
        } else if part.is_none() || video_id.is_none_or(|id| id.len() > 11 || id.contains('.')) {
            return None;
        }
    } else if pinned.is_some() {
        return None;
    }
    Some(url)
}

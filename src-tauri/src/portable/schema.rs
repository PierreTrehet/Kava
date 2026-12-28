//! Wire format shared with Portable.kt. ZIP entry names are checked but never
//! become local destinations. Unknown containers can be reported as unavailable.
use super::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fmt::Write};

pub const FORMAT: &str = "kava-portable";
pub const MAX_MANIFEST: usize = 8 * 1024 * 1024;
pub const MAX_BYTES: u64 = 1 << 40;
const MAX_ROWS: usize = 100_000;
const INVALID: &str = "link.manifestError";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub format: String,
    pub version: u32,
    #[serde(rename = "playlists")]
    pub groups: Vec<Group>,
    pub media: Vec<Track>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Group {
    pub name: String,
    pub media_ids: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Track {
    pub id: String,
    pub title: String,
    pub creator: String,
    pub seconds: u64,
    pub kind: String,
    pub file: String,
    pub bytes: u64,
    pub sha256: String,
}

pub fn hex(bytes: &[u8]) -> String {
    let mut result = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(result, "{byte:02x}");
    }
    result
}

pub fn digest(bytes: impl AsRef<[u8]>) -> String {
    hex(&Sha256::digest(bytes.as_ref()))
}

fn private_text(text: &str) -> bool {
    let folded = text.to_ascii_lowercase();
    if text
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        || text.contains('\\')
        || text
            .split_whitespace()
            .any(|s| s.starts_with('/') && s.len() > 1)
        || text.contains("../")
        || folded.contains(":/")
        || folded.contains("www.")
        || folded.contains("bearer ")
        || folded.contains("data:")
        || folded.contains("file:")
        || folded.contains("content:")
        || folded.contains("kava1|")
    {
        return true;
    }
    if !folded.contains(['=', ':']) {
        return false;
    }
    let flat = folded.replace([' ', '_', '-'], "");
    flat.match_indices(['=', ':']).any(|(at, _)| {
        [
            "cookie",
            "password",
            "token",
            "authorization",
            "secret",
            "signature",
            "apikey",
            "accesskey",
            "session",
            "sessionid",
        ]
        .iter()
        .any(|needle| flat[..at].ends_with(needle))
    })
}

// Decode for inspection only. In particular a title containing a literal '+',
// '&' or percentage is not a form submission and must survive unchanged.
pub(crate) fn private_label(input: &str) -> bool {
    let mut probe = std::borrow::Cow::Borrowed(input);
    for depth in 0..=3 {
        if private_text(&probe) {
            return true;
        }
        if !probe
            .as_bytes()
            .windows(3)
            .any(|b| b[0] == b'%' && b[1].is_ascii_hexdigit() && b[2].is_ascii_hexdigit())
        {
            return false;
        }
        if depth == 3 {
            return true;
        }
        let query = format!("text={}", probe.replace('&', "%26").replace('+', "%2B"));
        let Some((_, decoded)) = url::form_urlencoded::parse(query.as_bytes()).next() else {
            return true;
        };
        probe = std::borrow::Cow::Owned(decoded.into_owned());
    }
    true
}

// Bound labels in UTF-16 code units as on Android, without splitting a pair.
pub fn label(input: &str, max: usize) -> String {
    let text = input.split_whitespace().collect::<Vec<_>>().join(" ");
    if private_label(&text) {
        return String::new();
    }
    let mut units = 0;
    text.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= max
        })
        .collect::<String>()
        .trim_end()
        .to_owned()
}

pub fn unique_title(base: &str, used: &mut HashSet<String>) -> String {
    let base = label(base, 80);
    let base = if base.is_empty() { "Playlist" } else { &base };
    let mut name = base.to_owned();
    let mut i = 1;
    while !used.insert(name.to_lowercase()) {
        i += 1;
        let suffix = format!(" ({i})");
        name = format!("{}{}", label(base, 80 - suffix.len()), suffix);
    }
    name
}

fn id_ok(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

fn allowed_entry(raw: &str) -> bool {
    let Some((stem, ext)) = raw.strip_prefix("media/").and_then(|s| s.split_once('.')) else {
        return false;
    };
    let name = stem.to_ascii_uppercase();
    if matches!(name.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (name.len() == 4
            && (name.starts_with("COM") || name.starts_with("LPT"))
            && name.as_bytes()[3].is_ascii_digit())
    {
        return false;
    }
    id_ok(stem) && (1..=10).contains(&ext.len()) && ext.bytes().all(|c| c.is_ascii_alphanumeric())
}

pub fn supported(kind: &str, ext: &str) -> bool {
    match kind {
        "audio" => matches!(
            ext,
            "mp3" | "m4a" | "ogg" | "oga" | "aac" | "flac" | "wav" | "opus"
        ),
        "video" => matches!(ext, "mp4" | "m4v" | "webm" | "mkv" | "mov" | "3gp"),
        _ => false,
    }
}

impl Track {
    pub fn ext(&self) -> String {
        self.file
            .rsplit('.')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase()
    }
    pub fn supported(&self) -> bool {
        supported(&self.kind, &self.ext())
    }
}

impl Manifest {
    pub fn encode(&self) -> Result<Vec<u8>> {
        let data = serde_json::to_vec(self).map_err(|_| INVALID)?;
        if Self::parse(&data)? != *self {
            return Err(INVALID.into());
        }
        Ok(data)
    }

    pub fn parse(bytes: &[u8]) -> Result<Self> {
        if bytes.is_empty() || bytes.len() > MAX_MANIFEST {
            return Err(INVALID.into());
        }
        let body = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
        let mut value: Self = serde_json::from_slice(body).map_err(|_| INVALID)?;
        if value.format != FORMAT
            || value.version != 1
            || value.media.len() > MAX_ROWS
            || value.groups.is_empty()
            || value.groups.len() > 5_000
        {
            return Err(INVALID.into());
        }
        let (mut ids, mut names, mut checksums) = (HashSet::new(), HashSet::new(), HashSet::new());
        for row in &mut value.media {
            if !id_ok(&row.id)
                || !ids.insert(&row.id)
                || !allowed_entry(&row.file)
                || !names.insert(row.file.to_ascii_lowercase())
                || row.sha256.len() != 64
                || !row
                    .sha256
                    .bytes()
                    .all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f'))
                || !checksums.insert(&row.sha256)
                || !(1..=MAX_BYTES).contains(&row.bytes)
                || row.seconds > 31_536_000
                || !matches!(row.kind.as_str(), "audio" | "video")
                || row.title.trim().is_empty()
                || row.title.encode_utf16().count() > 1024
                || row.creator.encode_utf16().count() > 1024
            {
                return Err(INVALID.into());
            }
            row.title = label(&row.title, 240);
            if row.title.is_empty() {
                row.title = format!("Média {}", row.id);
            }
            row.creator = label(&row.creator, 240);
        }
        let mut count = 0;
        let mut mentioned = HashSet::new();
        let mut group_names = HashSet::new();
        for group in &mut value.groups {
            count += group.media_ids.len();
            if count > MAX_ROWS
                || group.name.trim().is_empty()
                || group.name.encode_utf16().count() > 256
                || group.media_ids.iter().any(|id| !ids.contains(id))
            {
                return Err(INVALID.into());
            }
            group.name = label(&group.name, 80);
            if group.name.is_empty() {
                group.name = "Playlist".into();
            }
            // Identities are derived from sanitized labels and ordered
            // hashes. Do not silently merge two groups after redaction.
            if !group_names.insert(group.name.clone()) {
                return Err(INVALID.into());
            }
            let mut included = HashSet::new();
            group.media_ids.retain(|id| included.insert(id.clone()));
            mentioned.extend(group.media_ids.iter());
        }
        if ids != mentioned {
            return Err(INVALID.into());
        }
        Ok(value)
    }
}

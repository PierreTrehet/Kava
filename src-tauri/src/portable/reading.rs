//! Validate both the list of entries and their streamed bytes. Never extract
//! paths from ZIP metadata or accept a caller-supplied destination name.
use super::{
    files::{check_path, checked_copy, copy_digest, open_regular, sources},
    parts,
    schema::{Manifest, Track, MAX_MANIFEST},
    Result, Status, Work,
};
use crate::state::AppState;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, BufReader, Cursor, Read, Seek},
    path::{Path, PathBuf},
};
use zip::{CompressionMethod, ZipArchive};

const INVALID: &str = "link.archiveInvalid";
const CHANGED: &str = "link.archiveChanged";

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Contents {
    pub manifest: Manifest,
    pub parts: Option<parts::Inventory>,
    files: HashSet<String>,
    unsupported: HashSet<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Existing {
    pub id: String,
    pub path: PathBuf,
}

pub(super) struct Import {
    pub path: PathBuf,
    pub contents: Contents,
    pub known: HashMap<String, Existing>,
}

impl Import {
    pub fn manifest(&self) -> &Manifest {
        &self.contents.manifest
    }

    pub fn status(&self, row: &Track) -> Status {
        if self.known.contains_key(&row.sha256) {
            Status::Present
        } else if !self.contents.files.contains(&row.file) {
            Status::Missing
        } else if self.contents.unsupported.contains(&row.file) {
            Status::Unsupported
        } else {
            Status::Ready
        }
    }

    pub fn additions(&self) -> impl Iterator<Item = &Track> {
        self.manifest()
            .media
            .iter()
            .filter(|item| self.status(item) == Status::Ready)
    }

    #[cfg(test)]
    pub fn needed(&self) -> u64 {
        self.additions().map(|i| i.bytes).sum()
    }
}

fn supported_header(item: &Track, head: &[u8]) -> bool {
    if !item.supported() {
        return false;
    }
    match item.ext().as_str() {
        "mp3" | "aac" => head.starts_with(b"ID3") || matches!(head,[0xff,b,..] if b&0xe0==0xe0),
        "wav" => {
            matches!(head.get(0..4), Some(b"RIFF" | b"RF64")) && head.get(8..12) == Some(b"WAVE")
        }
        "ogg" | "oga" | "opus" => head.starts_with(b"OggS"),
        "flac" => head.starts_with(b"fLaC") || head.starts_with(b"ID3"),
        "mkv" | "webm" => head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        "mp4" | "m4a" | "m4v" | "mov" | "3gp" => {
            matches!(head.get(4..8), Some(b"ftyp" | b"moov" | b"mdat" | b"wide"))
        }
        _ => false,
    }
}

fn manifest(input: impl Read) -> Result<Manifest> {
    let mut data = vec![];
    input
        .take((MAX_MANIFEST + 1) as u64)
        .read_to_end(&mut data)
        .map_err(|_| INVALID)?;
    Manifest::parse(&data)
}

struct Inspection<'a, 'w> {
    by_name: HashMap<&'a str, &'a Track>,
    seen: HashSet<String>,
    unsupported: HashSet<String>,
    work: &'w Work,
}

impl<'a, 'w> Inspection<'a, 'w> {
    fn new(manifest: &'a Manifest, expected: Option<&Contents>, work: &'w Work) -> Result<Self> {
        if expected.is_some_and(|e| e.manifest != *manifest) {
            return Err(CHANGED.into());
        }
        Ok(Self {
            by_name: manifest
                .media
                .iter()
                .map(|item| (item.file.as_str(), item))
                .collect(),
            seen: HashSet::new(),
            unsupported: HashSet::new(),
            work,
        })
    }

    fn inspect(
        &mut self,
        name: &str,
        size: u64,
        mut input: impl Read,
        consume: &mut impl FnMut(&Track, &mut dyn Read) -> Result<()>,
    ) -> Result<()> {
        let item = *self.by_name.get(name).ok_or(INVALID)?;
        if item.bytes != size || !self.seen.insert(name.to_string()) {
            return Err(INVALID.into());
        }
        self.work
            .step("link.stepVerify", self.seen.len(), self.by_name.len())?;
        let mut head = vec![0; size.min(32) as usize];
        input.read_exact(&mut head).map_err(|_| INVALID)?;
        if !supported_header(item, &head) {
            self.unsupported.insert(name.to_owned());
        }
        consume(item, &mut Cursor::new(head).chain(input))
    }
}

fn allowed_entry<R: Read>(file: &zip::read::ZipFile<'_, R>) -> bool {
    file.is_file()
        && !file.is_symlink()
        && !file.encrypted()
        && matches!(
            file.compression(),
            CompressionMethod::Stored | CompressionMethod::Deflated
        )
        && file.name_raw().len() <= 155
        && file.name_raw().is_ascii()
        && file.size()
            <= file
                .compressed_size()
                .saturating_mul(1024)
                .saturating_add(1024 * 1024)
}

pub(super) fn inspect(
    path: &Path,
    expected: Option<&Contents>,
    work: &Work,
    mut consume: impl FnMut(&Track, &mut dyn Read) -> Result<()>,
) -> Result<Contents> {
    work.check()?;
    check_path(path)?;
    let split = path.is_dir() && parts::detected(path, work)?;
    if expected.is_some_and(|old| old.parts.is_some() != split) {
        return Err(CHANGED.into());
    }
    let report = if split {
        let (inventory, file) =
            parts::open(path, expected.and_then(|old| old.parts.as_ref()), work)?;
        let mut report = inspect_zip(file, expected, work, &mut consume)?;
        report.parts = Some(inventory);
        report
    } else if path.is_dir() {
        let manifest = manifest(open_regular(&path.join("kava.json"))?)?;
        let mut check = Inspection::new(&manifest, expected, work)?;
        let dir = path.join("media");
        if dir.try_exists().map_err(|_| INVALID)? {
            check_path(&dir)?;
            for entry in fs::read_dir(dir).map_err(|_| INVALID)? {
                let entry = entry.map_err(|_| INVALID)?;
                let name = format!(
                    "media/{}",
                    entry.file_name().into_string().map_err(|_| INVALID)?
                );
                if !check.by_name.contains_key(name.as_str()) {
                    return Err(INVALID.into());
                }
                let file = open_regular(&entry.path())?;
                let len = file.metadata().map_err(|_| INVALID)?.len();
                check.inspect(&name, len, BufReader::new(file), &mut consume)?;
            }
        }
        let Inspection {
            seen, unsupported, ..
        } = check;
        Contents {
            manifest,
            parts: None,
            files: seen,
            unsupported,
        }
    } else {
        if !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("zip"))
        {
            return Err(INVALID.into());
        }
        let file = open_regular(path)?;
        inspect_zip(file, expected, work, &mut consume)?
    };
    if expected.is_some_and(|e| e != &report) {
        return Err(CHANGED.into());
    }
    Ok(report)
}

fn inspect_zip(
    file: impl Read + Seek,
    expected: Option<&Contents>,
    work: &Work,
    consume: &mut impl FnMut(&Track, &mut dyn Read) -> Result<()>,
) -> Result<Contents> {
    let mut zip =
        ZipArchive::new(BufReader::with_capacity(256 * 1024, file)).map_err(|_| INVALID)?;
    if zip.is_empty() || zip.len() > 100_001 || zip.offset() != 0 || zip.has_duplicate_names() {
        return Err(INVALID.into());
    }
    zip.validate_header_consistency().map_err(|_| INVALID)?;
    let manifest = {
        let first = zip.by_index(0).map_err(|_| INVALID)?;
        if first.header_start() != 0
            || first.name_raw() != b"kava.json"
            || first.size() > MAX_MANIFEST as u64
            || !allowed_entry(&first)
        {
            return Err(INVALID.into());
        }
        manifest(first)?
    };
    let mut check = Inspection::new(&manifest, expected, work)?;
    for index in 1..zip.len() {
        let entry = zip.by_index(index).map_err(|_| INVALID)?;
        if !allowed_entry(&entry) {
            return Err(INVALID.into());
        }
        let name = String::from_utf8(entry.name_raw().to_vec()).map_err(|_| INVALID)?;
        if entry.name().map_err(|_| INVALID)? != name {
            return Err(INVALID.into());
        }
        check.inspect(&name, entry.size(), entry, consume)?;
    }
    let Inspection {
        seen, unsupported, ..
    } = check;
    Ok(Contents {
        manifest,
        parts: None,
        files: seen,
        unsupported,
    })
}

pub(super) fn existing(
    state: &AppState,
    manifest: &Manifest,
    work: &Work,
) -> Result<HashMap<String, Existing>> {
    let wanted: HashMap<_, _> = manifest.media.iter().map(|i| (&i.sha256, i)).collect();
    let sizes: HashSet<_> = manifest
        .media
        .iter()
        .map(|i| (i.kind.as_str(), i.bytes))
        .collect();
    let mut rows = sources(state)?
        .into_values()
        .filter_map(|source| source.len().map(|size| (source, size)))
        .filter(|(source, size)| sizes.contains(&(source.kind.as_str(), *size)))
        .collect::<Vec<_>>();
    rows.sort_unstable_by(|(a, _), (b, _)| a.id.cmp(&b.id));
    let mut result = HashMap::new();
    for (i, (source, size)) in rows.iter().enumerate() {
        work.step("link.stepCompare", i + 1, rows.len())?;
        let Ok(file) = source.open(state) else {
            continue;
        };
        let Ok(key) = copy_digest(file, io::sink(), *size, work) else {
            work.check()?;
            continue;
        };
        if wanted
            .get(&key)
            .is_some_and(|row| row.kind == source.kind && row.bytes == *size)
        {
            result.entry(key).or_insert_with(|| Existing {
                id: source.id.clone(),
                path: source.path.clone(),
            });
        }
    }
    Ok(result)
}

pub(super) fn prepare_import(state: &AppState, path: &Path, work: &Work) -> Result<Import> {
    let contents = inspect(path, None, work, |row, input| {
        checked_copy(input, io::sink(), row, work)
    })?;
    let known = existing(state, &contents.manifest, work)?;
    Ok(Import {
        path: path.to_owned(),
        contents,
        known,
    })
}

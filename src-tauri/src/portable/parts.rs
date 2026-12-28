//! A split archive is a single ordinary ZIP. Its offsets and CRCs are relative
//! to the same stream whether a header, recording or directory crosses a part.
use super::{
    files::{check_path, copy_digest, open_regular},
    schema::Manifest,
    Result, Work,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};

pub(super) const GIB: u64 = 1 << 30;
pub(super) const DESCRIPTOR: &str = "kava.parts.json";
const FORMAT: &str = "kava-zip-parts";
const MAX_PARTS: usize = 4096;
const MAX_DESCRIPTOR: u64 = 1 << 20;
const INVALID: &str = "link.partsInvalid";
const MISSING: &str = "link.partsMissing";
const DAMAGED: &str = "link.partsDamaged";
const WRITE: &str = "link.writeFailed";

#[cfg(test)]
#[path = "parts_tests.rs"]
mod tests;

fn name(index: usize) -> String {
    format!("kava.zip.{:04}", index + 1)
}

pub(super) fn detected(dir: &Path, work: &Work) -> Result<bool> {
    match dir.join(DESCRIPTOR).symlink_metadata() {
        Ok(_) => return Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(INVALID.into()),
    }
    for item in fs::read_dir(dir).map_err(|_| INVALID)? {
        work.check()?;
        let item = item.map_err(|_| INVALID)?;
        if item
            .file_name()
            .to_string_lossy()
            .to_ascii_lowercase()
            .starts_with("kava.zip.")
        {
            return Err(MISSING.into());
        }
    }
    Ok(false)
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
pub(super) struct Layout {
    pub bytes: u64,
    pub size: u64,
}

impl Layout {
    // Count exactly the headers of the uncompressed ZIP emitted by packing.rs.
    // The extra ZIP64 field contains sizes, an offset, or both. No placeholder
    // media and no full-size temporary ZIP are needed for this preview.
    pub fn for_archive(manifest: &Manifest, limit: u64) -> Result<Self> {
        use zip::{ZIP64_BYTES_THR, ZIP64_ENTRY_THR};
        if !(1..=2 * GIB).contains(&limit) {
            return Err(INVALID.into());
        }
        let manifest_size = manifest.encode()?.len() as u64;
        let mut data = 0u64;
        let mut central = 0u64;
        for (filename, bytes) in std::iter::once(("kava.json", manifest_size))
            .chain(manifest.media.iter().map(|t| (t.file.as_str(), t.bytes)))
        {
            let name = filename.len() as u64;
            let sizes = bytes >= ZIP64_BYTES_THR;
            let offset = data >= ZIP64_BYTES_THR;
            central += 46
                + name
                + 4 * u64::from(sizes || offset)
                + 16 * u64::from(sizes)
                + 8 * u64::from(offset);
            data += 30 + name + bytes + 20 * u64::from(sizes);
        }
        let zip64 =
            manifest.media.len() + 1 > ZIP64_ENTRY_THR || data.max(central) > ZIP64_BYTES_THR;
        let bytes = data + central + 22 + 76 * u64::from(zip64);
        let layout = Self {
            bytes,
            size: limit.min(bytes),
        };
        if layout.count() > MAX_PARTS {
            return Err("link.partsLimit".into());
        }
        Ok(layout)
    }

    pub fn count(self) -> usize {
        self.bytes.div_ceil(self.size) as usize
    }

    pub fn overhead(self) -> u64 {
        MAX_DESCRIPTOR + self.count() as u64 * 4096
    }

    fn part_len(self, index: usize) -> u64 {
        (self.bytes - index as u64 * self.size).min(self.size)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Part {
    bytes: u64,
    sha256: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Inventory {
    format: String,
    version: u32,
    bytes: u64,
    parts: Vec<Part>,
}

impl Inventory {
    pub fn layout(&self) -> Layout {
        Layout {
            bytes: self.bytes,
            size: self.parts[0].bytes,
        }
    }

    fn parse(data: &[u8]) -> Result<Self> {
        if data.is_empty() || data.len() as u64 > MAX_DESCRIPTOR {
            return Err(INVALID.into());
        }
        let result: Self = serde_json::from_slice(data).map_err(|_| INVALID)?;
        if result.format != FORMAT
            || result.version != 1
            || !(1..=MAX_PARTS).contains(&result.parts.len())
        {
            return Err(INVALID.into());
        }
        // Serde also accepts positional arrays for structs. Check object
        // shape after the bounded, typed pass (which rejects duplicate keys).
        let shape: serde_json::Value = serde_json::from_slice(data).map_err(|_| INVALID)?;
        if !shape["parts"]
            .as_array()
            .is_some_and(|rows| rows.iter().all(serde_json::Value::is_object))
        {
            return Err(INVALID.into());
        }
        let first = result.parts[0].bytes;
        let mut total = 0;
        for (index, part) in result.parts.iter().enumerate() {
            if !(1..=2 * GIB).contains(&part.bytes)
                || part.bytes > first
                || (index + 1 < result.parts.len() && part.bytes != first)
                || part.sha256.len() != 64
                || !part
                    .sha256
                    .bytes()
                    .all(|c| matches!(c,b'0'..=b'9'|b'a'..=b'f'))
            {
                return Err(INVALID.into());
            }
            total += part.bytes;
        }
        if total != result.bytes {
            return Err(INVALID.into());
        }
        Ok(result)
    }
}

// No archive-supplied filename is ever opened. Even a directory with a valid
// second manifest must not silently fall back to the unpacked-folder mode.
fn exact_names(dir: &Path, layout: Layout, work: &Work) -> Result<()> {
    let mut required: HashSet<_> = (0..layout.count()).map(name).collect();
    required.insert(DESCRIPTOR.into());
    for child in fs::read_dir(dir).map_err(|_| INVALID)? {
        work.check()?;
        let item = child.map_err(|_| INVALID)?;
        let label = item.file_name().into_string().map_err(|_| INVALID)?;
        if !required.remove(&label) || !item.file_type().is_ok_and(|kind| kind.is_file()) {
            return Err(INVALID.into());
        }
    }
    if !required.is_empty() {
        return Err(MISSING.into());
    }
    Ok(())
}

fn single_file(file: &File) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the file stays alive and the output points to an initialized structure.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks > 1
            || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        {
            return Err(INVALID.into());
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if file.metadata().map_err(|_| INVALID)?.nlink() != 1 {
            return Err(INVALID.into());
        }
    }
    Ok(())
}

fn read_member(path: &Path) -> Result<File> {
    let file = open_regular(path).map_err(|_| INVALID)?;
    single_file(&file)?;
    Ok(file)
}

// Keep the same handles open from digest verification until ZIP inspection
// finishes. open_regular disallows replacement and concurrent writes on Windows.
pub(super) fn open(
    dir: &Path,
    expected: Option<&Inventory>,
    work: &Work,
) -> Result<(Inventory, Segments)> {
    work.check()?;
    check_path(dir)?;
    let mut data = vec![];
    read_member(&dir.join(DESCRIPTOR))?
        .take(MAX_DESCRIPTOR + 1)
        .read_to_end(&mut data)
        .map_err(|_| INVALID)?;
    let index = Inventory::parse(&data)?;
    if expected.is_some_and(|old| *old != index) {
        return Err("link.archiveChanged".into());
    }
    let layout = index.layout();
    exact_names(dir, layout, work)?;
    let mut handles = Vec::with_capacity(layout.count());
    for (i, part) in index.parts.iter().enumerate() {
        work.step("link.stepParts", i + 1, layout.count())?;
        let mut file = read_member(&dir.join(name(i)))?;
        if file.metadata().map_err(|_| DAMAGED)?.len() != part.bytes {
            return Err(DAMAGED.into());
        }
        let hash = copy_digest(&mut file, io::sink(), part.bytes, work).map_err(|error| {
            if error == "link.operationCancelled" {
                error
            } else {
                DAMAGED.into()
            }
        })?;
        if hash != part.sha256 {
            return Err(DAMAGED.into());
        }
        handles.push(file);
    }
    Ok((
        index,
        Segments {
            handles,
            layout,
            len: layout.bytes,
            position: 0,
            reset: true,
        },
    ))
}

pub(super) struct Segments {
    handles: Vec<File>,
    layout: Layout,
    len: u64,
    position: u64,
    reset: bool,
}

impl Segments {
    pub fn create(dir: &Path, layout: Layout, work: &Work) -> Result<Self> {
        let mut handles = Vec::with_capacity(layout.count());
        for i in 0..layout.count() {
            work.check()?;
            let mut options = File::options();
            options.read(true).write(true).create_new(true);
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                options.share_mode(0);
            }
            handles.push(options.open(dir.join(name(i))).map_err(|_| WRITE)?);
        }
        Ok(Self {
            handles,
            layout,
            len: 0,
            position: 0,
            reset: true,
        })
    }

    pub fn finish(mut self, dir: &Path, work: &Work) -> Result<()> {
        if self.len != self.layout.bytes {
            return Err(WRITE.into());
        }
        let mut parts = Vec::with_capacity(self.layout.count());
        // ZipWriter seeks back to fill in each local header. Hash the finalized
        // bytes, not the earlier placeholders, and keep the output locked.
        for (i, file) in self.handles.iter_mut().enumerate() {
            work.step("link.stepParts", i + 1, self.layout.count())?;
            file.sync_all()
                .and_then(|()| file.rewind())
                .map_err(|_| WRITE)?;
            single_file(file)?;
            let bytes = self.layout.part_len(i);
            let sha256 = copy_digest(file, io::sink(), bytes, work)?;
            parts.push(Part { bytes, sha256 });
        }
        let index = Inventory {
            format: FORMAT.into(),
            version: 1,
            bytes: self.len,
            parts,
        };
        let json = serde_json::to_vec(&index).map_err(|_| WRITE)?;
        Inventory::parse(&json)?;
        work.check()?;
        let mut descriptor = File::create_new(dir.join(DESCRIPTOR)).map_err(|_| WRITE)?;
        descriptor
            .write_all(&json)
            .and_then(|()| descriptor.sync_all())
            .map_err(|_| WRITE)?;
        exact_names(dir, self.layout, work)
    }

    fn window(&mut self, length: usize) -> io::Result<(&mut File, usize)> {
        let offset = self.position % self.layout.size;
        let index = (self.position / self.layout.size) as usize;
        let file = self
            .handles
            .get_mut(index)
            .ok_or(io::ErrorKind::UnexpectedEof)?;
        if self.reset || offset == 0 {
            file.seek(SeekFrom::Start(offset))?;
            self.reset = false;
        }
        Ok((
            file,
            length.min((self.layout.part_len(index) - offset) as usize),
        ))
    }
}

impl Seek for Segments {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        let next = match from {
            SeekFrom::Start(pos) => Some(pos),
            SeekFrom::End(delta) => self.len.checked_add_signed(delta),
            SeekFrom::Current(delta) => self.position.checked_add_signed(delta),
        }
        .ok_or(io::ErrorKind::InvalidInput)?;
        self.reset |= self.position != next;
        self.position = next;
        Ok(next)
    }
}

impl Read for Segments {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if out.is_empty() || self.position >= self.len {
            return Ok(0);
        }
        let (file, length) = self.window(out.len())?;
        let n = file.read(&mut out[..length])?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        self.position += n as u64;
        Ok(n)
    }
}

impl Write for Segments {
    fn write(&mut self, input: &[u8]) -> io::Result<usize> {
        if input.is_empty() {
            return Ok(0);
        }
        if self.position > self.len || self.position >= self.layout.bytes {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let (file, length) = self.window(input.len())?;
        let n = file.write(&input[..length])?;
        self.position += n as u64;
        self.len = self.len.max(self.position);
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        // File is unbuffered. finish() syncs every volume after ZIP finalization.
        Ok(())
    }
}

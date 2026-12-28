use super::{
    files::{self, check_path, checked_copy, copy_digest, open_regular, Source},
    parts::{Layout, Segments},
    schema::*,
    Entry, Result, Status, Work,
};
use crate::state::AppState;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Seek, Write},
    path::Path,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const CHANGED: &str = "link.listChanged";
const WRITE: &str = "link.writeFailed";
const EXISTS: &str = "link.targetTaken";

pub(super) struct Export {
    pub manifest: Manifest,
    pub omitted: Vec<Entry>,
    paths: HashMap<String, Source>,
}

fn pack_one(
    state: &AppState,
    row: &Source,
    manifest: &mut Manifest,
    paths: &mut HashMap<String, Source>,
    seen: &mut HashMap<String, String>,
    omitted: &mut Vec<Entry>,
    work: &Work,
) -> Result<Option<String>> {
    let ext = row.extension();
    let bytes = row.len().unwrap_or(0);
    let mut skip = |status| {
        omitted.push(Entry {
            title: if row.title.is_empty() {
                "Titre sans libellé".into()
            } else {
                row.title.clone()
            },
            kind: row.kind.clone(),
            bytes,
            status,
        });
        Ok(None)
    };
    if bytes == 0 {
        return skip(Status::Missing);
    }
    if !supported(&row.kind, &ext) {
        return skip(Status::Unsupported);
    }
    let Ok(input) = row.open(state) else {
        return skip(Status::Missing);
    };
    let sha256 = copy_digest(input, io::sink(), bytes, work)?;
    if let Some(id) = seen.get(&sha256) {
        return Ok(Some(id.clone()));
    }
    let id = format!("{:03}", manifest.media.len() + 1);
    manifest.media.push(Track {
        id: id.clone(),
        title: if row.title.is_empty() {
            format!("Média {id}")
        } else {
            row.title.clone()
        },
        creator: row.creator.clone(),
        seconds: row.seconds.min(31_536_000),
        kind: row.kind.clone(),
        file: format!("media/{id}.{ext}"),
        bytes,
        sha256: sha256.clone(),
    });
    paths.insert(id.clone(), row.clone());
    seen.insert(sha256, id.clone());
    Ok(Some(id))
}

pub(super) fn prepare_export(state: &AppState, ids: &[String], work: &Work) -> Result<Export> {
    if ids.is_empty() || ids.len() > 5_000 || ids.iter().collect::<HashSet<_>>().len() != ids.len()
    {
        return Err("link.limitLists".into());
    }
    let lists = state.playlists().map_err(|_| CHANGED)?;
    let by_id: HashMap<_, _> = lists.iter().map(|list| (&list.id, list)).collect();
    let selected = ids
        .iter()
        .map(|id| by_id.get(id).copied().ok_or(CHANGED))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let total: usize = selected.iter().map(|s| s.item_ids.len()).sum();
    if total > 100_000 {
        return Err("link.tooLarge".into());
    }
    let sources = files::sources(state)?;
    let mut manifest = Manifest {
        format: FORMAT.into(),
        version: 1,
        groups: vec![],
        media: vec![],
    };
    let (mut local, mut paths, mut seen) = (HashMap::new(), HashMap::new(), HashMap::new());
    let mut omitted = vec![];
    let mut names = HashSet::new();
    let mut done = 0;
    for list in selected {
        let mut group = Group {
            name: unique_title(&list.name, &mut names),
            media_ids: vec![],
        };
        let mut included = HashSet::new();
        for id in &list.item_ids {
            done += 1;
            work.step("link.stepFiles", done, total)?;
            if !local.contains_key(id) {
                let result = if let Some(item) = sources.get(id) {
                    pack_one(
                        state,
                        item,
                        &mut manifest,
                        &mut paths,
                        &mut seen,
                        &mut omitted,
                        work,
                    )?
                } else {
                    omitted.push(Entry {
                        title: "Titre sans copie locale".into(),
                        kind: String::new(),
                        bytes: 0,
                        status: Status::Missing,
                    });
                    None
                };
                local.insert(id, result);
            }
            if let Some(key) = &local[id] {
                if included.insert(key.clone()) {
                    group.media_ids.push(key.clone());
                }
            }
        }
        manifest.groups.push(group);
    }
    manifest.encode()?;
    Ok(Export {
        manifest,
        paths,
        omitted,
    })
}

impl Export {
    pub fn validate_sources(&self, state: &AppState) -> Result<()> {
        let current = files::sources(state)?;
        for item in self.paths.values() {
            if current
                .get(&item.id)
                .is_none_or(|row| row.path != item.path || row.kind != item.kind)
                || crate::commands::checked_media_path(state, &item.path).is_err()
            {
                return Err(CHANGED.into());
            }
        }
        Ok(())
    }
    pub fn estimated(&self) -> u64 {
        self.manifest
            .media
            .iter()
            .map(|f| f.bytes + 512)
            .sum::<u64>()
            + self
                .manifest
                .encode()
                .map(|data| data.len() as u64)
                .unwrap_or(0)
            + 65536
    }

    pub fn volume(&self, path: &Path, split: Option<Layout>) -> Result<super::publish::Volume> {
        check_path(path)?;
        if path.try_exists().map_err(|_| WRITE)? {
            return Err(EXISTS.into());
        }
        let dir = path.parent().filter(|p| p.is_dir()).ok_or(WRITE)?;
        Ok(super::publish::Volume {
            name: path
                .components()
                .next()
                .ok_or(WRITE)?
                .as_os_str()
                .to_string_lossy()
                .into_owned(),
            required: self.estimated() + 8 * 1024 * 1024 + split.map_or(0, Layout::overhead),
            available: crate::intake::free_space(dir),
        })
    }

    fn destination<'a>(
        &self,
        path: &'a Path,
        work: &Work,
        split: Option<Layout>,
    ) -> Result<&'a Path> {
        work.check()?;
        let volume = self.volume(path, split)?;
        if volume.available.is_none_or(|v| v < volume.required) {
            return Err("link.archiveSpace".into());
        }
        path.parent().ok_or_else(|| WRITE.into())
    }

    pub fn write_zip(&self, path: &Path, work: &Work) -> Result<()> {
        if !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("zip"))
        {
            return Err("link.zipOnly".into());
        }
        let dir = self.destination(path, work, None)?;
        let mut temp = tempfile::Builder::new()
            .prefix(".kava-export-")
            .tempfile_in(dir)
            .map_err(|_| WRITE)?;
        self.zip_into(temp.as_file_mut(), work)?;
        temp.as_file().sync_all().map_err(|_| WRITE)?;
        work.check()?;
        temp.persist_noclobber(path).map_err(|_| WRITE)?;
        Ok(())
    }

    fn zip_into(&self, target: &mut (impl Write + Seek), work: &Work) -> Result<()> {
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let mut zip = ZipWriter::new(target);
        zip.start_file("kava.json", opts).map_err(|_| WRITE)?;
        zip.write_all(&self.manifest.encode()?).map_err(|_| WRITE)?;
        for (index, item) in self.manifest.media.iter().enumerate() {
            work.step("link.stepArchive", index + 1, self.manifest.media.len())?;
            zip.start_file(&item.file, opts.large_file(item.bytes >= u32::MAX as u64))
                .map_err(|_| WRITE)?;
            let source = open_regular(&self.paths[&item.id].path)?;
            checked_copy(source, &mut zip, item, work)?;
        }
        zip.finish()
            .map_err(|_| WRITE)?
            .flush()
            .map_err(|_| WRITE.into())
    }

    pub fn write_parts(&self, path: &Path, size: u64, work: &Work) -> Result<()> {
        let layout = Layout::for_archive(&self.manifest, size)?;
        let dir = self.destination(path, work, Some(layout))?;
        let temp = tempfile::Builder::new()
            .prefix(".kava-export-")
            .tempdir_in(dir)
            .map_err(|_| WRITE)?;
        let mut split = Segments::create(temp.path(), layout, work)?;
        self.zip_into(&mut split, work)?;
        split.finish(temp.path(), work)?;
        Self::commit_directory(temp, path, work)
    }

    pub fn write_folder(&self, path: &Path, work: &Work) -> Result<()> {
        let dir = self.destination(path, work, None)?;
        let temp = tempfile::Builder::new()
            .prefix(".kava-export-")
            .tempdir_in(dir)
            .map_err(|_| WRITE)?;
        let contents = self.manifest.encode()?;
        fs::create_dir(temp.path().join("media")).map_err(|_| WRITE)?;
        for (index, item) in self.manifest.media.iter().enumerate() {
            work.step("link.stepFolder", index + 1, self.manifest.media.len())?;
            // Only use identifiers generated by Kava for the flat media directory.
            let copy = temp
                .path()
                .join("media")
                .join(format!("{}.{}", item.id, item.ext()));
            let mut sink = fs::File::create_new(copy).map_err(|_| WRITE)?;
            checked_copy(
                open_regular(&self.paths[&item.id].path)?,
                &mut sink,
                item,
                work,
            )?;
            sink.sync_all().map_err(|_| WRITE)?;
        }
        fs::write(temp.path().join("kava.json"), contents).map_err(|_| WRITE)?;
        Self::commit_directory(temp, path, work)
    }

    fn commit_directory(temp: tempfile::TempDir, path: &Path, work: &Work) -> Result<()> {
        work.check()?;
        check_path(path)?;
        if path.try_exists().map_err(|_| WRITE)? {
            return Err(EXISTS.into());
        }
        fs::rename(temp.path(), path).map_err(|_| WRITE)?;
        let _ = temp.keep();
        Ok(())
    }
}

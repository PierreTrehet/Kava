//! Private, disposable thumbnail storage. The pairing and the artwork
//! revision are opaque. A cache key is never a webview or playback token.
use super::protocol::{hash, now};
use parking_lot::Mutex;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Result};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

const NAME: &str = "nearby-thumbnails.db";
const MAX_IMAGES: i64 = 2048;
const MAX_TOTAL: i64 = 64 * 1024 * 1024;

#[derive(Clone, Eq, PartialEq)]
pub(super) struct Key {
    owner: String,
    tag: String,
}

impl Key {
    pub fn new(peer: &str, tag: &str) -> Self {
        Self {
            owner: hash(peer),
            tag: tag.to_owned(),
        }
    }
}

fn open(path: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_NOFOLLOW
            | OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    db.busy_timeout(Duration::from_millis(250))?;
    db.execute_batch(
        "PRAGMA journal_mode=MEMORY;
         PRAGMA synchronous=NORMAL;
         PRAGMA secure_delete=ON;
         CREATE TABLE IF NOT EXISTS covers(
           owner TEXT NOT NULL, tag TEXT NOT NULL, touched INTEGER NOT NULL,
           digest TEXT NOT NULL, data BLOB NOT NULL, UNIQUE(owner,tag)
         );
         CREATE INDEX IF NOT EXISTS cover_usage ON covers(touched);",
    )?;
    Ok(db)
}

fn read(db: &Connection, key: &Key) -> Result<Option<Vec<u8>>> {
    let row = db.query_row(
        "SELECT digest,data FROM covers WHERE owner=?1 AND tag=?2 AND length(data) BETWEEN 4 AND ?3",
        params![key.owner, key.tag, super::phone::COVER_BYTES as i64],
        |row| Ok((row.get::<_,String>(0)?, row.get::<_,Vec<u8>>(1)?))
    ).optional()?;
    let Some((checksum, bytes)) = row else {
        return Ok(None);
    };
    if hash(&bytes) != checksum {
        db.execute(
            "DELETE FROM covers WHERE owner=?1 AND tag=?2",
            params![key.owner, key.tag],
        )?;
        return Ok(None);
    }
    // Limit writes during rapid scrolling through recently viewed tracks.
    let _ = db.execute(
        "UPDATE covers SET touched=?3 WHERE owner=?1 AND tag=?2 AND touched<?3-30000",
        params![key.owner, key.tag, now() as i64],
    );
    Ok(Some(bytes))
}

fn store(db: &mut Connection, key: &Key, bytes: &[u8], count: i64, budget: i64) -> Result<()> {
    let tx = db.transaction()?;
    tx.execute(
        "INSERT OR REPLACE INTO covers(owner,tag,touched,digest,data) VALUES(?1,?2,?3,?4,?5)",
        params![key.owner, key.tag, now() as i64, hash(bytes), bytes],
    )?;
    let (rows, total): (i64, i64) =
        tx.query_row("SELECT count(*),sum(length(data)) FROM covers", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
    if rows > count || total > budget {
        tx.execute(
            "DELETE FROM covers WHERE rowid IN (
                SELECT id FROM (
                    SELECT rowid AS id, row_number() OVER recent AS rank,
                        sum(length(data)) OVER recent AS total
                    FROM covers WINDOW recent AS (ORDER BY touched DESC, rowid DESC)
                ) WHERE rank>?1 OR total>?2
            )",
            params![count, budget],
        )?;
    }
    tx.commit()
}

pub(super) struct Cache {
    path: PathBuf,
    db: Mutex<Option<Connection>>,
}

impl Cache {
    pub fn new(root: &Path) -> Self {
        Self {
            path: root.join(NAME),
            db: Mutex::new(None),
        }
    }

    // Call from a blocking worker only, never under the player's mutex.
    // A locked, full or unavailable cache is equivalent to a cold start.
    fn with<T>(&self, run: impl FnOnce(&mut Connection) -> Result<T>) -> Option<T> {
        let mut guard = self.db.lock();
        if guard.is_none() {
            *guard = Some(open(&self.path).ok()?);
        }
        run(guard.as_mut()?).ok()
    }

    pub fn get(&self, key: &Key) -> Option<Vec<u8>> {
        self.with(|db| read(db, key)).flatten()
    }

    pub fn save(&self, key: &Key, data: &[u8], allowed: impl FnOnce() -> bool) {
        self.with(|db| {
            if allowed() {
                store(db, key, data, MAX_IMAGES, MAX_TOTAL)?;
            }
            Ok(())
        });
    }

    pub fn forget(&self, peer: &str) {
        if self.path.is_file() {
            self.with(|db| db.execute("DELETE FROM covers WHERE owner=?1", [hash(peer)]));
        }
    }

    pub fn remove(&self, keys: &[Key]) {
        if keys.is_empty() {
            return;
        }
        self.with(|db| {
            let tx = db.transaction()?;
            for key in keys {
                tx.execute(
                    "DELETE FROM covers WHERE owner=?1 AND tag=?2",
                    params![key.owner, key.tag],
                )?;
            }
            tx.commit()
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_cache_is_bounded_pair_scoped_and_discards_corruption() {
        let root = tempfile::tempdir().unwrap();
        let mut db = open(&root.path().join(NAME)).unwrap();
        let a = Key::new("a", &hash("song"));
        let b = Key::new("b", &hash("song"));
        let c = Key::new("a", &hash("clip"));
        let bytes = vec![1; 48];
        store(&mut db, &a, &bytes, 2, 100).unwrap();
        assert_eq!(read(&db, &b).unwrap(), None);
        store(&mut db, &b, &bytes, 2, 100).unwrap();
        db.execute("UPDATE covers SET touched=0 WHERE owner=?1", [&b.owner])
            .unwrap();
        store(&mut db, &c, &bytes, 2, 100).unwrap();
        assert_eq!(read(&db, &c).unwrap(), Some(bytes.clone()));
        assert_eq!(read(&db, &b).unwrap(), None);
        db.execute("UPDATE covers SET data=zeroblob(48) WHERE tag=?1", [&a.tag])
            .unwrap();
        assert_eq!(read(&db, &a).unwrap(), None);
        store(&mut db, &a, &[2; 77], 2, 100).unwrap();
        assert_eq!(read(&db, &c).unwrap(), None);
        assert_eq!(read(&db, &a).unwrap(), Some(vec![2; 77]));
        store(&mut db, &b, &bytes, 2, 200).unwrap();
        Cache::new(root.path()).forget("a");
        assert_eq!(read(&db, &a).unwrap(), None);
        assert_eq!(read(&db, &b).unwrap(), Some(bytes));
    }
}

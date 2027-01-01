//! This database lives outside both the checkout and the portable profile
//! archive. Content-addressed blobs back immutable pairs and their undo journal.
use super::{File, LIMIT, MISSING, Pair, Result, STALE};
use crate::runtime::now;
use crate::runtime::project_context;
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tuki_protocol::{TurnFile, TurnFiles};

const AGE: u64 = 30 * 24 * 60 * 60 * 1000;
const CAP: u64 = 512 * 1024 * 1024;

#[derive(Clone)]
pub(super) struct Key {
    pub thread: String,
    pub root: PathBuf,
    pub id: String,
}

impl Key {
    pub fn new(thread: &str, root: &Path, id: &str) -> Result<Self> {
        if root.to_str().is_none() || uuid::Uuid::parse_str(id).is_err() {
            return Err(MISSING.into());
        }
        Ok(Self {
            thread: thread.into(),
            root: root.into(),
            id: id.into(),
        })
    }

    fn checkout(&self, db: &Connection) -> Result<String> {
        Ok(db
            .query_row(
                "SELECT checkout FROM turns WHERE id=? AND thread=? AND root=?",
                params![self.id, self.thread, self.root.to_str()],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(MISSING)?)
    }
}

fn open(profile: &Path) -> Result<Connection> {
    if profile.ancestors().any(|dir| dir.join(".git").exists()) {
        return Err(MISSING.into());
    }
    let folder = profile.join("turns");
    let builder = &mut fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(builder, 0o700);
    if let Err(e) = builder.create(&folder)
        && e.kind() != std::io::ErrorKind::AlreadyExists
    {
        return Err(e.into());
    }
    if folder.canonicalize()? != folder {
        return Err(MISSING.into());
    }
    let path = folder.join("history.sqlite3");
    project_context::regular(&path)?;
    let db = Connection::open(path)?;
    db.execute_batch("PRAGMA foreign_keys=ON;
        PRAGMA page_size=4096;
        PRAGMA max_page_count=131072;
        PRAGMA secure_delete=ON;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY, thread TEXT, root TEXT, checkout TEXT, created INTEGER, undo TEXT, interrupted INTEGER DEFAULT 0);
        CREATE TABLE IF NOT EXISTS blobs(hash BLOB PRIMARY KEY, bytes BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS pairs(turn TEXT REFERENCES turns(id) ON DELETE CASCADE,
            path TEXT, a BLOB, b BLOB, am INTEGER, bm INTEGER, staged TEXT, PRIMARY KEY(turn,path));")?;
    Ok(db)
}

fn collect(db: &Connection) -> Result<()> {
    db.execute_batch(
        "DELETE FROM blobs WHERE hash NOT IN
        (SELECT a FROM pairs WHERE a IS NOT NULL UNION SELECT b FROM pairs WHERE b IS NOT NULL)",
    )?;
    Ok(())
}

async fn access<T: Send + 'static>(
    work: impl FnOnce(&Connection) -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(move || -> Result<T> {
        let profile = crate::paths::get()
            .data
            .as_ref()
            .ok_or(MISSING)?
            .canonicalize()?;
        let mut db = open(&profile)?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if tx.execute(
            "DELETE FROM turns WHERE created < ? AND interrupted=0",
            [now().saturating_sub(AGE) as i64],
        )? > 0
        {
            collect(&tx)?;
        }
        let result = work(&tx)?;
        tx.commit()?;
        Ok(result)
    })
    .await?
}

fn put(db: &Connection, f: Option<&File>) -> Result<Option<Vec<u8>>> {
    let Some(f) = f else { return Ok(None) };
    let hash = Sha256::digest(&f.bytes).to_vec();
    db.execute(
        "INSERT OR IGNORE INTO blobs VALUES(?,?)",
        params![hash, f.bytes],
    )?;
    Ok(Some(hash))
}

fn reserve(db: &Connection, bytes: u64, cap: u64) -> Result<()> {
    loop {
        let used: i64 = db.query_row(
            "SELECT (page_count-freelist_count)*page_size
             FROM pragma_page_count,pragma_freelist_count,pragma_page_size",
            [],
            |r| r.get(0),
        )?;
        if used as u64 + bytes <= cap {
            return Ok(());
        }
        if db.execute(
            "DELETE FROM turns WHERE id=(
              SELECT id FROM turns WHERE interrupted=0 ORDER BY undo IS NOT NULL, created LIMIT 1)",
            [],
        )? == 0
        {
            return Err("No space for turn history.".into());
        }
        collect(db)?;
    }
}

pub(super) async fn save(key: Key, checkout: String, pairs: Vec<Pair>) -> Result<()> {
    access(move |db| {
        let bytes = pairs
            .iter()
            .map(|p| {
                (p.path.len()
                    + 1024
                    + p.before
                        .iter()
                        .chain(&p.after)
                        .map(|f| f.bytes.len())
                        .sum::<usize>()) as u64
            })
            .sum::<u64>();
        reserve(db, bytes + 65536, CAP)?;
        db.execute(
            "INSERT INTO turns(id,thread,root,checkout,created) VALUES(?,?,?,?,?)",
            params![
                key.id,
                key.thread,
                key.root.to_str(),
                checkout,
                now() as i64
            ],
        )?;
        for p in pairs {
            let a = p.before.as_ref();
            let b = p.after.as_ref();
            db.execute(
                "INSERT INTO pairs VALUES(?,?,?,?,?,?,?)",
                params![
                    key.id,
                    p.path,
                    put(db, a)?,
                    put(db, b)?,
                    a.map(|f| f.mode),
                    b.map(|f| f.mode),
                    p.index
                ],
            )?;
        }
        Ok(())
    })
    .await
}

pub(super) async fn recovery(thread: &str, root: &Path) -> Result<Option<String>> {
    let thread = thread.to_string();
    let root = root.to_str().ok_or(MISSING)?.to_owned();
    access(move |db| {
        let id = db
            .query_row(
                "SELECT id FROM turns WHERE thread=? AND root=? AND undo IS NOT NULL
             ORDER BY interrupted DESC, created DESC LIMIT 1",
                params![thread, root],
                |row| row.get(0),
            )
            .optional()?;
        Ok(id)
    })
    .await
}

pub(super) async fn list(key: Key) -> Result<TurnFiles> {
    access(move |db| {
        key.checkout(db)?;
        let (undo, interrupted): (Option<String>, bool) = db.query_row(
            "SELECT undo, interrupted FROM turns WHERE id=?",
            [&key.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let mut stmt =
            db.prepare("SELECT path,a IS NULL,b IS NULL FROM pairs WHERE turn=? ORDER BY path")?;
        let changes = stmt
            .query_map([key.id], |row| {
                Ok(TurnFile {
                    path: row.get(0)?,
                    created: row.get(1)?,
                    deleted: row.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(TurnFiles {
            changes,
            undo: serde_json::from_str(undo.as_deref().unwrap_or("[]"))?,
            interrupted,
        })
    })
    .await
}

pub(super) async fn load(key: Key, paths: Vec<String>) -> Result<(String, Vec<Pair>)> {
    access(move |db| {
        let checkout = key.checkout(db)?;
        let mut stmt = db.prepare(
            "SELECT x.bytes,y.bytes,am,bm,staged,a,b FROM pairs
             LEFT JOIN blobs x ON x.hash=a LEFT JOIN blobs y ON y.hash=b
             WHERE turn=? AND path=?",
        )?;
        let mut pairs = vec![];
        for path in paths {
            let mut rows = stmt.query(params![key.id, path])?;
            let row = rows.next()?.ok_or(STALE)?;
            let file = |col: usize| -> Result<Option<File>> {
                let Some(hash) = row.get::<_, Option<Vec<u8>>>(col + 5)? else {
                    return Ok(None);
                };
                let bytes: Vec<u8> = row.get(col)?;
                if bytes.len() > LIMIT || Sha256::digest(&bytes)[..] != hash {
                    return Err(STALE.into());
                }
                Ok(Some(File {
                    bytes,
                    mode: row.get(col + 2)?,
                }))
            };
            pairs.push(Pair {
                path,
                before: file(0)?,
                after: file(1)?,
                index: row.get(4)?,
            });
        }
        Ok((checkout, pairs))
    })
    .await
}

// The validated current bytes are already stored as the pair's after image.
// Commit the selected references before touching the first working file.
pub(super) async fn journal(key: Key, paths: Vec<String>, interrupted: bool) -> Result<()> {
    access(move |db| {
        key.checkout(db)?;
        let value = if paths.is_empty() {
            None
        } else {
            Some(serde_json::to_string(&paths)?)
        };
        db.execute(
            "UPDATE turns SET undo=?,interrupted=? WHERE id=?",
            params![value, interrupted, key.id],
        )?;
        Ok(())
    })
    .await
}

//! Read one consistent database snapshot and restore validated records atomically.
use super::*;
use crate::snapshot::{Backup, Conversation};
use rusqlite::OpenFlags;
use uuid::Uuid;

pub(crate) fn open_snapshot(dir: &Path) -> Result<Sqlite> {
    let db = Sqlite(Connection::open_with_flags(
        dir.join("tuki.sqlite3"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?);
    // A single WAL snapshot includes committed edits from every viewer, even while
    // the owner keeps writing. Never migrate the source or take the writer lock.
    db.0.execute_batch("BEGIN")?;
    if db
        .0
        .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?
        != 1
    {
        return Err("Unsupported database version".into());
    }
    Ok(db)
}

#[cfg(test)]
pub(crate) fn populate(db: &mut Sqlite, mut backup: Backup) -> Result<()> {
    import(db, |write| {
        for conversation in std::mem::take(&mut backup.conversations) {
            write(conversation)?;
        }
        Ok(backup)
    })
}

// Keep the transaction private until the complete archive, including cross-record
// references and the reviewed digest, has been checked by the caller.
fn import(
    db: &mut Sqlite,
    load: impl FnOnce(&mut dyn FnMut(Conversation) -> Result<()>) -> Result<Backup>,
) -> Result<()> {
    let tx = db.0.transaction()?;
    let backup = load(&mut |mut c| {
        if let Some(last) = c.entries.last() {
            c.thread["restoredThrough"] = last["position"].clone();
        }
        put_conversation(&tx, &c.thread, Some(c.outbox), c.entries)?;
        for mut turn in c.profile {
            let spans = turn.spans.take().ok_or("Missing profile timeline")?;
            profile::put(&tx, field(&c.thread, "id")?, turn, 0, spans)?;
        }
        Ok(())
    })?;
    for root in backup.projects {
        tx.execute("INSERT INTO projects VALUES(?)", [root])?;
    }
    // A backup describes membership, never a location for private instructions.
    // Remap every identity so a restored file cannot select an existing context.
    let mut identities = std::collections::HashMap::new();
    for mut folder in backup.folders {
        if let Some(id) = folder.id.take() {
            folder.id = Some(
                identities
                    .entry(id)
                    .or_insert_with(|| Uuid::new_v4().to_string())
                    .clone(),
            );
        }
        put_folder(&tx, &folder)?;
    }
    let mut preferences = backup.preferences;
    if let Some(rows) = preferences
        .get_mut("projectSnoozes")
        .and_then(Value::as_object_mut)
    {
        for (old, state) in std::mem::take(rows) {
            let id = identities.get(&old).ok_or("Invalid project snooze")?;
            rows.insert(id.clone(), state);
        }
    }
    tx.execute(
        "INSERT INTO preferences VALUES(1,?)",
        [preferences.to_string()],
    )?;
    for task in backup.schedules {
        tx.execute(
            "INSERT INTO schedules VALUES(?,?)",
            params![task.id, serde_json::to_string(&task)?],
        )?;
    }
    for row in backup.usage {
        put_usage(&tx, &row)?;
    }
    // Never blend this copy with an older desktop's IndexedDB or legacy agent files.
    for name in ["legacy-files", "desktop-file:", "desktop-http:"] {
        tx.execute("INSERT INTO imports VALUES(?)", [name])?;
    }
    tx.commit()?;
    Ok(())
}

pub(crate) fn restore_database(
    stage: &Path,
    load: impl FnOnce(&mut dyn FnMut(Conversation) -> Result<()>) -> Result<Backup>,
) -> Result<()> {
    let mut db = Sqlite::open(&stage.join("tuki.sqlite3"))?;
    import(&mut db, load)?;
    db.0.close().map_err(|(_, error)| error)?;
    Ok(())
}

#[cfg(test)]
mod tests;

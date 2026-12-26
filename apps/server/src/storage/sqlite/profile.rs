//! One summary per turn, with the detailed timeline read only on demand.
use super::*;
use crate::storage::{ProfileCheckpoint, ProfileWrite};
use rusqlite::Transaction;
use tuki_protocol::{ProfileFlag, ProfileSpan, ProfileTurn};

// Keep the order aligned with the two partial indexes. A plain lookup by
// thread alone can make SQLite check every prompt for an active turn.
const ACTIVE: &str = "SELECT data FROM profile_turns
    WHERE thread=? AND json_extract(data,'$.active')
    ORDER BY rowid DESC LIMIT 1";
const PAGE: &str = "SELECT data FROM profile_turns
    WHERE thread=? AND rowid<? AND NOT json_extract(data,'$.active')
    ORDER BY rowid DESC LIMIT ?";

pub(super) fn open(db: &Connection) -> Result<()> {
    let rebuild = !db.table_exists(None, "profile_totals")?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS profile_turns(
            thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
            id TEXT NOT NULL, data TEXT NOT NULL,
            PRIMARY KEY(thread,id));
         CREATE INDEX IF NOT EXISTS profile_active
            ON profile_turns(thread) WHERE json_extract(data,'$.active');
         CREATE INDEX IF NOT EXISTS profile_completed
            ON profile_turns(thread) WHERE NOT json_extract(data,'$.active');
         CREATE TABLE IF NOT EXISTS profile_totals(
            thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
            data TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS profile_prompt
            ON profile_turns(thread,json_extract(data,'$.entry'));
         CREATE TABLE IF NOT EXISTS profile_spans(
            thread TEXT NOT NULL, turn TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL,
            PRIMARY KEY(thread,turn,seq),
            FOREIGN KEY(thread,turn) REFERENCES profile_turns(thread,id) ON DELETE CASCADE)
            WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS profile_entry
            ON profile_spans(thread,json_extract(data,'$.entry'));",
    )?;
    // The writer owns the profile lock. The last committed duration already
    // includes the open interval. Time while the app was down isn't activity.
    let query = if rebuild {
        "SELECT thread,data FROM profile_turns ORDER BY rowid"
    } else {
        "SELECT thread,data FROM profile_turns WHERE json_extract(data,'$.active') ORDER BY thread,rowid"
    };
    let turns = db
        .prepare(query)?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (thread, data) in turns {
        let mut turn: ProfileTurn = serde_json::from_str(&data)?;
        if turn.active {
            turn.active = false;
            turn.flags.push(ProfileFlag::Interrupted);
        }
        save_summary(db, &thread, &mut turn)?;
    }
    Ok(())
}

pub(super) fn checkpoint(db: &Connection, thread: &str) -> Result<ProfileCheckpoint> {
    let data: Option<String> = db
        .prepare_cached("SELECT data FROM profile_totals WHERE thread=?")?
        .query_row([thread], |r| r.get(0))
        .optional()?;
    Ok(data
        .map(|s| serde_json::from_str(&s))
        .transpose()?
        .unwrap_or_default())
}

pub(super) fn load(
    db: &Connection,
    thread: &str,
    before: Option<&str>,
    turn: Option<&str>,
    limit: u32,
) -> Result<Value> {
    let mut active = one(db, ACTIVE, [thread])?;
    let mut before_found = true;
    let mut rows = Vec::new();
    if let Some(id) = turn {
        if active["id"] == id {
            active["spans"] = spans(db, thread, id)?;
        } else {
            let mut row = one(
                db,
                "SELECT data FROM profile_turns WHERE thread=? AND id=?",
                params![thread, id],
            )?;
            if !row.is_null() {
                row["spans"] = spans(db, thread, id)?;
                rows.push(row);
            }
        }
    } else {
        // An open or still-unsaved cursor belongs to the recorder's tail.
        // The thread index orders equal keys by rowid. Seek directly to the
        // cursor and read one extra summary to signal another page.
        let mut end = i64::MAX;
        if let Some(id) = before {
            let position = db
                .query_row(
                    "SELECT rowid FROM profile_turns
                     WHERE thread=? AND id=? AND NOT json_extract(data,'$.active')",
                    params![thread, id],
                    |r| r.get::<_, i64>(0),
                )
                .optional()?;
            before_found = position.is_some();
            end = position.unwrap_or(i64::MAX);
        }
        let mut statement = db.prepare_cached(PAGE)?;
        let mut page = statement.query(params![thread, end, limit.min(50) + 1])?;
        while let Some(row) = page.next()? {
            rows.push(serde_json::from_str(row.get_ref(0)?.as_str()?)?);
        }
        rows.reverse();
    }
    Ok(json!({
        "completed": checkpoint(db, thread)?,
        "rows": rows,
        "active": active,
        "before_found": before_found,
    }))
}

fn spans(db: &Connection, thread: &str, id: &str) -> Result<Value> {
    many(
        db,
        "SELECT data FROM profile_spans WHERE thread=? AND turn=? ORDER BY seq",
        params![thread, id],
    )
}

pub(super) fn backup(db: &Connection, thread: &str) -> Result<Value> {
    // The backup reader can open an older profile without migrating it.
    if !db.table_exists(None, "profile_turns")? {
        return Ok(json!([]));
    }
    // SQLite can return the scalar subquery as TEXT. Preserve the array
    // type at the json_set boundary, including for an empty timeline.
    many(
        db,
        "SELECT json_set(t.data,'$.betweenMs',0,'$.spans',json((
            SELECT json_group_array(json(s.data) ORDER BY s.seq)
            FROM profile_spans s WHERE s.thread=t.thread AND s.turn=t.id
         ))) FROM profile_turns t WHERE thread=? ORDER BY t.rowid",
        [thread],
    )
}

fn save_summary(db: &Connection, thread: &str, turn: &mut ProfileTurn) -> Result<()> {
    // The viewer supplies the prompt preview. Recompute derived values here
    // so backups cannot supply aggregate or inter-turn timing data.
    turn.prompt = None;
    turn.spans = None;
    turn.between_ms = 0;
    if !turn.active {
        let mut completed = checkpoint(db, thread)?;
        completed.include(turn);
        db.prepare_cached(
            "INSERT INTO profile_totals(thread,data) VALUES(?,?)
             ON CONFLICT(thread) DO UPDATE SET data=excluded.data",
        )?
        .execute(params![thread, serde_json::to_string(&completed)?])?;
    }
    // A previously failed write can arrive after a rewind removed an entry
    // in the already committed prefix. Never re-enable that link.
    db.prepare_cached(
        "INSERT INTO profile_turns(thread,id,data) VALUES(?,?,?)
         ON CONFLICT(thread,id) DO UPDATE SET data=CASE
            WHEN json_extract(profile_turns.data,'$.rewound')
            THEN json_set(excluded.data,'$.rewound',json('true'))
            ELSE excluded.data END",
    )?
    .execute(params![thread, turn.id, serde_json::to_string(turn)?])?;
    Ok(())
}

pub(super) fn put(
    db: &Connection,
    thread: &str,
    mut turn: ProfileTurn,
    from: usize,
    spans: Vec<ProfileSpan>,
) -> Result<()> {
    crate::storage::check_profile_id(&turn.id)?;
    // Completion is immutable. Replaying a batch cannot count a turn twice.
    let complete = db.prepare_cached(
        "SELECT 1 FROM profile_turns WHERE thread=? AND id=? AND NOT json_extract(data,'$.active')",
    )?.exists(params![thread, turn.id])?;
    if complete {
        return Ok(());
    }
    save_summary(db, thread, &mut turn)?;
    db.prepare_cached("DELETE FROM profile_spans WHERE thread=? AND turn=? AND seq>=?")?
        .execute(params![thread, turn.id, i64::try_from(from)?])?;
    let mut insert =
        db.prepare_cached("INSERT INTO profile_spans(thread,turn,seq,data) VALUES(?,?,?,?)")?;
    for (seq, span) in (from..).zip(spans) {
        insert.execute(params![
            thread,
            turn.id,
            i64::try_from(seq)?,
            serde_json::to_string(&span)?
        ])?;
    }
    Ok(())
}

pub(super) fn commit(
    mut tx: Transaction<'_>,
    thread: &str,
    writes: Vec<ProfileWrite>,
) -> Result<Value> {
    if !writes.is_empty() {
        // A failed timeline must not lose the prompt, queue or response.
        // Keep the entire batch dirty at the caller for an idempotent retry.
        let save = tx.savepoint()?;
        let result = writes.into_iter().try_for_each(|write| -> Result<()> {
            if write.discard {
                save.execute(
                    "DELETE FROM profile_turns WHERE thread=? AND id=? AND json_extract(data,'$.active')",
                    params![thread, write.turn.id],
                )?;
                Ok(())
            } else {
                put(&save, thread, write.turn, write.from, write.spans)
            }
        });
        if result.is_err() {
            save.finish()?;
            tx.commit()?;
            return Ok(Value::Bool(false));
        }
        save.commit()?;
    }
    tx.commit()?;
    Ok(Value::Null)
}

// A new prompt may reuse a deleted position. Keep the measurements, but
// invalidate both prompt and activity links in the same transaction.
pub(super) fn detach(db: &Connection, thread: &str, position: i64) -> Result<()> {
    db.prepare_cached(
        "UPDATE profile_turns SET data=json_set(data,'$.rewound',json('true'))
         WHERE thread=?1 AND id IN (
            SELECT id FROM profile_turns WHERE thread=?1 AND json_extract(data,'$.entry')=?2
            UNION ALL
            SELECT turn FROM profile_spans WHERE thread=?1 AND json_extract(data,'$.entry')=?2
         )",
    )?
    .execute(params![thread, position])?;
    db.prepare_cached(
        "UPDATE profile_spans SET data=json_set(data,'$.entry',NULL)
         WHERE thread=? AND json_extract(data,'$.entry')=?",
    )?
    .execute(params![thread, position])?;
    Ok(())
}

#[cfg(test)]
mod tests;

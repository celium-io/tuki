//! A source owns only the records it created and only the mapped columns.
//! Preview runs the same transaction as apply, then rolls it back.
use super::*;
use crate::storage::{RecordChange, RecordOperation, SourceAction, SourceRequest, SourceRows};
use sha2::{Digest, Sha256};
use tuki_protocol::{
    AppImport, AppImportRow, AppRefresh, AppSource, AppSourcePage, AppSourceState, AppTarget,
};

pub(super) fn open(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_sources(
        app TEXT NOT NULL REFERENCES apps(id), view TEXT NOT NULL, collection TEXT NOT NULL,
        state TEXT NOT NULL, due INTEGER, PRIMARY KEY(app,view)) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS app_source_due ON app_sources(due) WHERE due IS NOT NULL;
        CREATE TABLE IF NOT EXISTS app_source_rows(
        app TEXT NOT NULL, view TEXT NOT NULL, external BLOB NOT NULL, record TEXT NOT NULL,
        digest BLOB NOT NULL, PRIMARY KEY(app,view,external),
        FOREIGN KEY(app,view) REFERENCES app_sources(app,view) ON DELETE CASCADE) WITHOUT ROWID;",
    )?;
    Ok(())
}

pub(super) fn pause_app(db: &Connection, app: &str) -> Result<()> {
    db.execute(
        "UPDATE app_sources SET due=NULL, state=json_set(state,'$.next',NULL,
        '$.source.refresh','manual','$.revision',lower(hex(randomblob(16))),
        '$.status','App published. Review the source before scheduling again.')
        WHERE app=? AND due IS NOT NULL",
        [app],
    )?;
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM app_sources WHERE app=? AND due IS NOT NULL)",
        [app],
        |r| r.get::<_, bool>(0),
    )? {
        return Err("Could not pause app schedules.".into());
    }
    Ok(())
}

pub(super) fn due(db: &Connection, now: i64) -> Result<AppResult> {
    let mut stmt = db.prepare(
        "SELECT s.app,s.view,a.published,s.state FROM app_sources s
        JOIN apps a ON a.id=s.app WHERE s.due<=? ORDER BY s.due LIMIT 1",
    )?;
    let mut rows = stmt.query([now])?;
    let Some(row) = rows.next()? else {
        return Ok(AppResult::Done);
    };
    let target = AppTarget {
        app: row.get(0)?,
        view: row.get(1)?,
        published: row.get(2)?,
    };
    Ok(AppResult::DueSource(
        target,
        serde_json::from_str(&row.get::<_, String>(3)?)?,
    ))
}

fn save(db: &Connection, t: &AppTarget, collection: &str, state: &AppSourceState) -> Result<()> {
    let saved = db.execute(
        "INSERT INTO app_sources(app,view,collection,state,due) VALUES(?,?,?,?,?)
         ON CONFLICT(app,view) DO UPDATE SET collection=excluded.collection,
         state=excluded.state,due=excluded.due",
        params![
            t.app,
            t.view,
            collection,
            serde_json::to_string(state)?,
            state.next
        ],
    )?;
    if saved != 1 {
        return Err("Could not save the source.".into());
    }
    Ok(())
}

pub(super) fn execute(db: &mut Connection, request: SourceRequest) -> Result<AppResult> {
    let SourceRequest {
        target: t,
        revision,
        now,
        access,
        shutdown,
        deadline,
        action,
    } = request;
    let reading = matches!(action, SourceAction::Read);
    let previewing = matches!(action, SourceAction::Preview(..));
    let tx = db.transaction_with_behavior(if reading {
        TransactionBehavior::Deferred
    } else {
        TransactionBehavior::Immediate
    })?;
    let definition = published(&tx, &t.app, t.published)?;
    let collection = &definition.view(&t.view)?.collection;
    let saved = tx
        .query_row(
            "SELECT collection,state FROM app_sources WHERE app=? AND view=?",
            params![t.app, t.view],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    let mut state = match saved {
        Some((owner, data)) => {
            if owner != *collection
                && !matches!(action, SourceAction::Read | SourceAction::Disconnect)
            {
                return Err("The collection changed. Disconnect this source first.".into());
            }
            serde_json::from_str(&data)?
        }
        None => AppSourceState {
            revision: String::new(),
            source: None,
            next: None,
            checked: None,
            status: String::new(),
        },
    };
    if !reading && state.revision != revision {
        return Err("Source changed. Reopen it and preview again.".into());
    }
    if matches!(action, SourceAction::Refresh(_) | SourceAction::Failed)
        && state.next.is_none_or(|v| v > now)
    {
        return Err("Refresh is no longer due.".into());
    }
    let mut preview = None;
    match action {
        SourceAction::Read => {}
        SourceAction::Disconnect => {
            tx.execute(
                "DELETE FROM app_source_rows WHERE app=? AND view=?",
                params![t.app, t.view],
            )?;
            if tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_source_rows WHERE app=? AND view=?)",
                params![t.app, t.view],
                |r| r.get::<_, bool>(0),
            )? {
                return Err("Could not disconnect the source.".into());
            }
            state.source = None;
            state.checked = None;
            state.next = None;
            state.status = "Disconnected. Imported records were kept.".into();
        }
        SourceAction::Pause | SourceAction::Failed => {
            let source = state.source.as_mut().ok_or("No connected source.")?;
            source.refresh = AppRefresh::Manual;
            state.next = None;
            state.status = if matches!(action, SourceAction::Failed) {
                "Refresh failed. Schedule paused. Check the feed and preview again."
            } else {
                "Schedule paused."
            }
            .into();
        }
        change => {
            let (source, rows, expected) = match change {
                SourceAction::Preview(s, r) => (s, r, None),
                SourceAction::Apply(s, r, expected) => (s, r, Some(expected)),
                SourceAction::Refresh(r) => {
                    (state.source.clone().ok_or("Source unavailable.")?, r, None)
                }
                _ => unreachable!(),
            };
            if state.source.as_ref().is_some_and(|old| {
                old.url != source.url || old.key != source.key || old.columns != source.columns
            }) {
                return Err(
                    "Disconnect the previous source before changing its address or columns.".into(),
                );
            }
            if source.url.is_none() && source.refresh != AppRefresh::Manual {
                return Err("Files can only be refreshed manually.".into());
            }
            save(&tx, &t, collection, &state)?;
            let report = import(&tx, &definition, &t, &source, rows)?;
            if expected.is_some_and(|e| e != report) {
                return Err("Records changed. Preview again.".into());
            }
            if previewing {
                preview = Some(report)
            } else {
                state.status = format!(
                    "{} added, {} updated, {} unchanged, {} skipped.",
                    report.changes.iter().filter(|r| r.before.is_none()).count(),
                    report.changes.iter().filter(|r| r.before.is_some()).count(),
                    report.unchanged,
                    report.skipped
                );
                state.checked = Some(now);
                state.next = match source.refresh {
                    AppRefresh::Manual => None,
                    AppRefresh::Hourly => Some(now + 3_600_000),
                    AppRefresh::Daily => Some(now + 86_400_000),
                };
                state.source = Some(source);
            }
        }
    }
    if !reading && !previewing {
        state.revision = Uuid::new_v4().to_string();
        save(&tx, &t, collection, &state)?;
    }
    if access.upgrade().is_none()
        || *shutdown.borrow()
        || shutdown.has_changed().is_err()
        || std::time::Instant::now() >= deadline
    {
        return Err("Apps access expired.".into());
    }
    if previewing {
        tx.rollback()?
    } else {
        tx.commit()?
    }
    Ok(AppResult::Source(Box::new(AppSourcePage {
        state,
        preview,
        ticket: None,
    })))
}

fn import(
    db: &Connection,
    def: &Definition,
    t: &AppTarget,
    source: &AppSource,
    rows: SourceRows,
) -> Result<AppImport> {
    let view = def.view(&t.view)?;
    if !(1..=50).contains(&rows.len()) || source.columns.is_empty() {
        return Err("Choose columns and 1 to 50 rows.".into());
    }
    let mut report = AppImport {
        changes: Vec::new(),
        skipped: 0,
        unchanged: 0,
    };
    let mut count: i64 = db.query_row(
        "SELECT count(*) FROM app_source_rows WHERE app=? AND view=?",
        params![t.app, t.view],
        |r| r.get(0),
    )?;
    for (key, fields) in rows {
        if fields.keys().ne(source.columns.keys()) {
            return Err("Columns changed.".into());
        }
        for (name, value) in &fields {
            def.visible_scalar(view, name, Some(&serde_json::to_value(value)?))?;
        }
        let digest = Sha256::digest(serde_json::to_vec(&fields)?);
        // A tombstone must still match after purge. Keep no plaintext key.
        let external = Sha256::digest(key.as_bytes());
        let linked = db
            .query_row(
                "SELECT record,digest FROM app_source_rows WHERE app=? AND view=? AND external=?",
                params![t.app, t.view, &external[..]],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?)),
            )
            .optional()?;
        let run = |op| records::run(db, &t.app, def, &t.view, op);
        let (before, op) = if let Some((id, prior)) = linked {
            // A removed row remains linked so a later refresh cannot resurrect it.
            let live: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_records
                 WHERE app=? AND collection=? AND id=? AND trashed=0)",
                params![t.app, view.collection, id],
                |r| r.get(0),
            )?;
            if !live {
                report.skipped += 1;
                continue;
            }
            let AppResult::Row(mut current) = run(RecordOperation::Read { id: id.clone() })? else {
                return Err("Missing row.".into());
            };
            current
                .row
                .fields
                .retain(|field, _| fields.contains_key(field));
            if Sha256::digest(serde_json::to_vec(&current.row.fields)?)[..] != prior[..] {
                report.skipped += 1;
                continue;
            }
            if fields == current.row.fields {
                report.unchanged += 1;
                continue;
            }
            let revision = current.row.revision;
            let set = serde_json::to_value(&fields)?
                .as_object()
                .ok_or("Invalid row.")?
                .clone();
            (
                Some(current.row),
                RecordOperation::Change {
                    id,
                    expected: revision,
                    change: RecordChange::Edit { set, clear: vec![] },
                },
            )
        } else {
            count += 1;
            if count > 1000 {
                return Err("Source limit reached (1,000 linked records).".into());
            }
            (
                None,
                RecordOperation::Create(serde_json::to_value(&fields)?),
            )
        };
        let AppResult::Row(saved) = run(op)? else {
            return Err("Record not saved.".into());
        };
        if db.execute(
            "INSERT INTO app_source_rows(app,view,external,record,digest) VALUES(?,?,?,?,?)
            ON CONFLICT(app,view,external) DO UPDATE SET digest=excluded.digest",
            params![t.app, t.view, &external[..], saved.row.id, &digest[..]],
        )? != 1
        {
            return Err("Could not link the imported record.".into());
        }
        report.changes.push(AppImportRow {
            key,
            before,
            fields,
        });
    }
    Ok(report)
}

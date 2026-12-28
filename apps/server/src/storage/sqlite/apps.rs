//! App identity belongs to the profile. Only publishing or restoring appends
//! a version. The revision also advances on draft edits and discards.
use super::*;
use crate::app_definition::Definition;
use crate::storage::AppChange;
use rusqlite::TransactionBehavior;
use uuid::Uuid;

pub(super) const MAX_CHECKPOINTS: i64 = 20;

pub(super) mod records;
pub(super) mod writes;

#[cfg(test)]
mod tests;

pub(super) fn open(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS apps(
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            created INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
            revision INTEGER NOT NULL CHECK(revision > 0),
            published INTEGER,
            draft TEXT,
            CHECK(published IS NOT NULL OR draft IS NOT NULL),
            FOREIGN KEY(id,published) REFERENCES app_versions(app,version));
         CREATE TABLE IF NOT EXISTS app_checkpoints(
            app TEXT NOT NULL REFERENCES apps(id),
            revision INTEGER NOT NULL CHECK(revision > 0),
            definition TEXT NOT NULL,
            PRIMARY KEY(app,revision)) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS app_exchanges(
            seq INTEGER PRIMARY KEY,
            app TEXT NOT NULL REFERENCES apps(id),
            id TEXT NOT NULL UNIQUE,
            exchange TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS app_history ON app_exchanges(app,seq);
         CREATE TABLE IF NOT EXISTS app_write_settings(
            app TEXT PRIMARY KEY NOT NULL REFERENCES apps(id),
            revision INTEGER NOT NULL CHECK(revision > 0),
            policy TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS app_versions(
            app TEXT NOT NULL REFERENCES apps(id),
            version INTEGER NOT NULL CHECK(version > 0),
            created INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
            definition TEXT NOT NULL,
            PRIMARY KEY(app,version)) WITHOUT ROWID;",
    )?;
    records::open(db)
}

pub(in crate::storage::sqlite) fn save_exchange(
    db: &Connection,
    app: &str,
    exchange: &tuki_protocol::AppExchange,
) -> Result<()> {
    use tuki_protocol::{AppChatResult, AppScope};
    let data = serde_json::to_string(exchange)?;
    if !Uuid::parse_str(&exchange.id).is_ok_and(|id| id.to_string() == exchange.id)
        || exchange.question.trim().is_empty()
        || exchange.answer.trim().is_empty()
        || exchange.agent.is_empty()
        || exchange.model.is_empty()
        || exchange.selected > 50
        || (exchange.scope == AppScope::Selected && exchange.selected == 0)
        || matches!(
            exchange.result,
            AppChatResult::Pending {} | AppChatResult::Saved { count: 0 | 51.. }
        )
        || data.len() > 64 * 1024
    {
        return Err("Invalid app exchange".into());
    }
    db.execute(
        "INSERT INTO app_exchanges(app,id,exchange) VALUES(?,?,?)",
        params![app, exchange.id, data],
    )?;
    Ok(())
}

pub(super) fn chat_history(
    db: &mut Connection,
    app: &str,
    version: i64,
    before: Option<String>,
) -> Result<Value> {
    let tx = db.transaction()?;
    published(&tx, app, version)?;
    let end = match before {
        None => i64::MAX,
        Some(id) => tx.query_row(
            "SELECT seq FROM app_exchanges WHERE app=? AND id=?",
            params![app, id],
            |row| row.get(0),
        )?,
    };
    let mut statement = tx.prepare(
        "SELECT exchange FROM app_exchanges WHERE app=? AND seq<? ORDER BY seq DESC LIMIT 11",
    )?;
    let mut rows = statement.query(params![app, end])?;
    let mut turns = Vec::new();
    while let Some(row) = rows.next()? {
        turns.push(serde_json::from_str::<tuki_protocol::AppExchange>(
            &row.get::<_, String>(0)?,
        )?);
    }
    Ok(serde_json::to_value(turns)?)
}

pub(super) fn create(db: &Connection, bytes: &[u8]) -> Result<Value> {
    let draft = Definition::parse(bytes)?;
    let id = Uuid::new_v4().to_string();
    if db.execute(
        "INSERT INTO apps(id,name,revision,draft) VALUES(?,?,1,?)",
        params![id, draft.name(), serde_json::to_string(&draft)?],
    )? != 1
    {
        return Err("App creation failed".into());
    }
    Ok(json!({"id":id, "revision":1, "published":null}))
}

pub(super) fn list(db: &Connection, after: Option<String>) -> Result<Value> {
    many(
        db,
        "SELECT json_object('id',id,'name',name,'created',created,'revision',revision,
        'published',published,'hasDraft',json(iif(draft IS NULL,'false','true')))
        FROM apps WHERE id > ? ORDER BY id LIMIT 50",
        [after.unwrap_or_default()],
    )
}

pub(super) fn draft_history(db: &Connection, id: &str) -> Result<Value> {
    many(
        db,
        "SELECT json_object('revision',revision,'name',json_extract(definition,'$.name'))
        FROM app_checkpoints WHERE app=? ORDER BY revision DESC LIMIT ?",
        params![id, MAX_CHECKPOINTS],
    )
}

pub(super) fn history(db: &Connection, id: &str, before: Option<i64>) -> Result<Value> {
    many(
        db,
        "SELECT json_object('version',version,'created',created)
        FROM app_versions WHERE app=? AND version < ? ORDER BY version DESC LIMIT 50",
        params![id, before.unwrap_or(i64::MAX)],
    )
}

pub(super) fn version(db: &Connection, id: &str, number: i64) -> Result<Definition> {
    let data: String = db.query_row(
        "SELECT definition FROM app_versions WHERE app=? AND version=?",
        params![id, number],
        |row| row.get(0),
    )?;
    Ok(Definition::parse(data.as_bytes())?)
}

pub(super) fn published(db: &Connection, id: &str, expected: i64) -> Result<Definition> {
    let current: Option<i64> =
        db.query_row("SELECT published FROM apps WHERE id=?", [id], |r| r.get(0))?;
    if current != Some(expected) {
        return Err("Reload the published app".into());
    }
    version(db, id, expected)
}

struct App {
    created: i64,
    revision: i64,
    published: Option<i64>,
    current: Option<Definition>,
    draft: Option<Definition>,
}

impl App {
    fn load(db: &Connection, id: &str) -> Result<Self> {
        let (created, revision, published, draft) = db.query_row(
            "SELECT created,revision,published,draft FROM apps WHERE id=?",
            [id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            },
        )?;
        let current = published
            .map(|number| version(db, id, number))
            .transpose()?;
        let draft = draft
            .map(|data| validate(current.as_ref(), data.as_bytes()))
            .transpose()?;
        Ok(Self {
            created,
            revision,
            published,
            current,
            draft,
        })
    }
}

// Unpublished fields can still be removed. Only published fields constrain edits.
fn validate(current: Option<&Definition>, bytes: &[u8]) -> Result<Definition> {
    Ok(match current {
        Some(definition) => definition.revise(bytes)?,
        None => Definition::parse(bytes)?,
    })
}

pub(super) fn read(db: &mut Connection, id: &str) -> Result<Value> {
    let tx = db.transaction()?;
    let app = App::load(&tx, id)?;
    tx.commit()?;
    Ok(
        json!({"id":id, "created":app.created, "revision":app.revision,
        "published":app.published, "current":app.current, "draft":app.draft}),
    )
}

pub(super) fn change(
    db: &mut Connection,
    id: &str,
    expected: i64,
    change: AppChange,
) -> Result<Value> {
    // Take the writer slot before comparing the revision. No other writer
    // can replace the draft between validation and publication.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let app = App::load(&tx, id)?;
    let result = apply(&tx, id, expected, change, app)?;
    tx.commit()?;
    Ok(result)
}

fn apply(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    expected: i64,
    change: AppChange,
    mut app: App,
) -> Result<Value> {
    if app.revision != expected {
        return Err("App changed. Reload before editing.".into());
    }
    let revision = app
        .revision
        .checked_add(1)
        .ok_or("App revision limit reached")?;
    // A revision that reaches publication already has a permanent version.
    // Save displaced drafts and prune only inside the same transaction.
    if let Some(draft) = &app.draft
        && !matches!(change, AppChange::Publish)
        && tx.execute(
            "INSERT INTO app_checkpoints(app,revision,definition) VALUES(?,?,?)",
            params![id, expected, serde_json::to_string(draft)?],
        )? != 1
    {
        return Err("Cannot save draft checkpoint".into());
    }
    let publish = match change {
        AppChange::RecoverDraft { revision: earlier } => {
            if earlier >= expected {
                return Err("Expected an earlier draft".into());
            }
            let data: String = tx.query_row(
                "SELECT definition FROM app_checkpoints WHERE app=? AND revision=?",
                params![id, earlier],
                |r| r.get(0),
            )?;
            app.draft = Some(validate(app.current.as_ref(), data.as_bytes())?);
            None
        }
        AppChange::SaveDraft(bytes) => {
            app.draft = Some(validate(app.current.as_ref(), &bytes)?);
            None
        }
        AppChange::DiscardDraft => {
            if app.current.is_none() {
                return Err("Cannot discard the only definition".into());
            }
            app.draft.take().ok_or("No draft to discard")?;
            None
        }
        AppChange::Publish => Some(app.draft.take().ok_or("No draft to publish")?),
        AppChange::Restore { version: earlier } => {
            if app.draft.is_some() {
                return Err("Publish or discard the draft before restoring".into());
            }
            if earlier >= app.published.ok_or("No published version")? {
                return Err("Expected an earlier version".into());
            }
            let current = app.current.as_ref().ok_or("No published definition")?;
            Some(current.restore(&version(tx, id, earlier)?)?)
        }
    };
    tx.execute("DELETE FROM app_checkpoints WHERE app=?1 AND revision IN
        (SELECT revision FROM app_checkpoints WHERE app=?1 ORDER BY revision DESC LIMIT -1 OFFSET ?2)",
        params![id,MAX_CHECKPOINTS])?;
    if let Some(definition) = publish {
        let number = app
            .published
            .unwrap_or(0)
            .checked_add(1)
            .ok_or("App version limit reached")?;
        if tx.execute(
            "INSERT INTO app_versions(app,version,definition) VALUES(?,?,?)",
            params![id, number, serde_json::to_string(&definition)?],
        )? != 1
        {
            return Err("Version creation failed".into());
        }
        app.published = Some(number);
        app.current = Some(definition);
    }
    let name = app
        .current
        .as_ref()
        .or(app.draft.as_ref())
        .ok_or("Missing definition")?
        .name();
    let draft = app.draft.as_ref().map(serde_json::to_string).transpose()?;
    if tx.execute(
        "UPDATE apps SET name=?,revision=?,published=?,draft=? WHERE id=?",
        params![name, revision, app.published, draft, id],
    )? != 1
    {
        return Err("App update failed".into());
    }
    Ok(json!({"id":id,"revision":revision,"published":app.published}))
}

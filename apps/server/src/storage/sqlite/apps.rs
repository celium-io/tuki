//! App identity belongs to the profile. Only publishing or restoring appends
//! a version. The revision also advances on draft edits and discards.
use super::*;
use crate::app_definition::Definition;
use crate::storage::{AppChange, AppDocument as App, AppOperation, AppResult, CatalogEntry};
use rusqlite::TransactionBehavior;
use tuki_protocol::{AppExchange, AppReceipt, AppSummary};
use uuid::Uuid;

pub(super) const MAX_CHECKPOINTS: i64 = 20;

pub(super) mod records;
mod sources;
pub(super) mod writes;

#[cfg(test)]
mod tests;

pub(super) fn execute(db: &mut Connection, op: AppOperation) -> Result<AppResult> {
    use AppOperation::*;
    Ok(match op {
        DueSource(now) => sources::due(db, now)?,
        Source(request) => sources::execute(db, *request)?,
        Chat {
            conversation,
            target,
            before,
            selection,
            revision,
        } => {
            let tx = db.transaction()?;
            let definition = published(&tx, &target.app, target.published)?;
            let settings = writes::settings(&tx, &target.app)?;
            if revision.is_some_and(|r| r != settings.revision) {
                return Err("Agent permissions changed. Check the current settings.".into());
            }
            records::check_selection(&tx, &target.app, &definition, &target.view, &selection)?;
            let budget = if revision.is_some() {
                12_000
            } else {
                usize::MAX
            };
            let history = chat_history(&tx, &target.app, conversation.as_deref(), before, budget)?;
            let conversations = if revision.is_none() {
                chat_list(&tx, &target.app)?
            } else {
                Vec::new()
            };
            tx.commit()?;
            AppResult::Chat {
                settings,
                history,
                conversations,
            }
        }
        CheckView(target) => {
            let tx = db.transaction()?;
            published(&tx, &target.app, target.published)?
                .view(&target.view)
                .map_err(|_| "Reopen the current app view.")?;
            tx.commit()?;
            AppResult::Done
        }
        SaveAppExchange {
            app,
            published: version,
            exchange,
        } => {
            let tx = db.transaction()?;
            published(&tx, &app, version)?;
            save_exchange(&tx, &app, &exchange)?;
            tx.commit()?;
            AppResult::Done
        }
        AppSettings { app } => AppResult::Settings(writes::settings(db, &app)?),
        SetAppSettings {
            app,
            expected,
            policy,
        } => AppResult::Settings(writes::configure(db, &app, expected, policy)?),
        SubmitAppChanges(submission) => writes::submit(db, submission)?,
        CreateApp { definition } => AppResult::Receipt(create(db, &definition)?),
        Apps { after } => AppResult::Catalog(list(db, after)?),
        DescribeApp {
            id,
            published: version,
        } => {
            let tx = db.transaction()?;
            let definition = published(&tx, &id, version)?;
            tx.commit()?;
            AppResult::Definition(definition)
        }
        ReadApp { id } => {
            let tx = db.transaction()?;
            let app = App::load(&tx, &id)?;
            tx.commit()?;
            AppResult::Document(app)
        }
        DraftHistory { id } => AppResult::Data(draft_history(db, &id)?),
        AppHistory { id, before } => AppResult::Data(history(db, &id, before)?),
        ReadAppVersion {
            id,
            version: number,
        } => AppResult::Definition(version(db, &id, number)?),
        ChangeApp {
            id,
            expected,
            change: action,
        } => AppResult::Receipt(change(db, &id, expected, action)?),
        Records {
            app,
            published,
            view,
            operation,
        } => records::execute(db, &app, published, &view, operation)?,
    })
}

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
         CREATE INDEX IF NOT EXISTS app_chat_history ON app_exchanges(app, json_extract(exchange,'$.conversation'),seq)
            WHERE json_valid(exchange);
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
    sources::open(db)?;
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
        || exchange
            .conversation
            .as_ref()
            .is_some_and(|s| !Uuid::parse_str(s).is_ok_and(|id| id.to_string() == *s))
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
    if db.execute(
        "INSERT INTO app_exchanges(app,id,exchange) VALUES(?,?,?)",
        params![app, exchange.id, data],
    )? != 1
    {
        return Err("App exchange not saved".into());
    }
    Ok(())
}

// A missing conversation identifies the original chat, including restored profiles.
// Project only a short title and the most recent recipient for the switcher.
fn chat_list(db: &Connection, app: &str) -> Result<Vec<tuki_protocol::AppConversation>> {
    let mut stmt = db.prepare(
        "WITH chats AS (
            SELECT json_extract(exchange,'$.conversation') AS chat, min(seq) AS first, max(seq) AS last
            FROM app_exchanges WHERE app=? AND json_valid(exchange) GROUP BY json_extract(exchange,'$.conversation'))
         SELECT chat, substr(json_extract(f.exchange,'$.question'),1,64),
                json_extract(l.exchange,'$.agent'), json_extract(l.exchange,'$.model')
         FROM chats JOIN app_exchanges f ON f.seq=first JOIN app_exchanges l ON l.seq=last
         ORDER BY first",
    )?;
    let rows = stmt.query_map([app], |row| {
        Ok(tuki_protocol::AppConversation {
            id: row.get(0)?,
            title: row.get(1)?,
            agent: row.get(2)?,
            model: row.get(3)?,
            pending: false,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn chat_history(
    tx: &Connection,
    app: &str,
    conversation: Option<&str>,
    before: Option<String>,
    mut budget: usize,
) -> Result<Vec<AppExchange>> {
    let end = match before {
        None => i64::MAX,
        Some(id) => tx.query_row(
            "SELECT seq FROM app_exchanges WHERE app=? AND id=? AND json_extract(exchange,'$.conversation') IS ?",
            params![app, id, conversation],
            |row| row.get(0),
        )?,
    };
    let mut statement = tx.prepare(
        "SELECT exchange FROM app_exchanges WHERE app=? AND json_valid(exchange) AND json_extract(exchange,'$.conversation') IS ? AND seq<? ORDER BY seq DESC LIMIT 11",
    )?;
    let mut rows = statement.query(params![app, conversation, end])?;
    let mut turns = Vec::new();
    while let Some(row) = rows.next()? {
        // Saved exchanges already have the exact JSON encoding used in prompts.
        let encoded: String = row.get(0)?;
        if encoded.len() > budget {
            break;
        }
        budget -= encoded.len();
        turns.push(serde_json::from_str(&encoded)?);
    }
    Ok(turns)
}

fn create(db: &Connection, draft: &Definition) -> Result<AppReceipt> {
    let data = serde_json::to_string(draft)?;
    if data.len() > crate::app_definition::MAX_BYTES {
        return Err("App definition too large".into());
    }
    let id = Uuid::new_v4().to_string();
    if db.execute(
        "INSERT INTO apps(id,name,revision,draft) VALUES(?,?,1,?)",
        params![id, draft.name(), data],
    )? != 1
    {
        return Err("App creation failed".into());
    }
    Ok(AppReceipt {
        id,
        revision: 1,
        published: None,
    })
}

fn list(db: &Connection, after: Option<String>) -> Result<Vec<CatalogEntry>> {
    // Optional hints must not make a damaged definition hide the rest of the page.
    // Keep JSON types until decoding so only string labels reach the library.
    let mut stmt = db.prepare(
        "SELECT a.id,a.name,a.revision,a.published,a.draft IS NOT NULL,a.created,
            CASE WHEN json_valid(a.draft) THEN a.draft -> '$.name' END,
            CASE WHEN json_valid(coalesce(v.definition,a.draft))
                THEN coalesce(v.definition,a.draft) -> '$.collections[0].fields[0].label' END,
            CASE WHEN json_valid(coalesce(v.definition,a.draft))
                THEN coalesce(v.definition,a.draft) -> '$.collections[0].fields[1].label' END
        FROM apps a LEFT JOIN app_versions v ON v.app=a.id AND v.version=a.published
        WHERE a.id > ? ORDER BY a.id LIMIT 50",
    )?;
    let rows = stmt.query_map([after.unwrap_or_default()], |r| {
        let label = |index: usize| -> rusqlite::Result<Option<String>> {
            Ok(r.get::<_, Option<String>>(index)?
                .and_then(|raw| serde_json::from_str::<String>(&raw).ok())
                .filter(|text| crate::app_definition::label(text)))
        };
        Ok(CatalogEntry {
            created: r.get(5)?,
            summary: AppSummary {
                id: r.get(0)?,
                name: r.get(1)?,
                revision: r.get(2)?,
                published: r.get(3)?,
                has_draft: r.get(4)?,
                draft_name: label(6)?,
                field_labels: [label(7)?, label(8)?].into_iter().flatten().collect(),
            },
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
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
            id: id.to_owned(),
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

pub(super) fn change(
    db: &mut Connection,
    id: &str,
    expected: i64,
    change: AppChange,
) -> Result<AppReceipt> {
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
) -> Result<AppReceipt> {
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
        AppChange::SaveDraft(draft) => {
            if let Some(current) = &app.current {
                current.check_successor(&draft)?;
            }
            app.draft = Some(draft);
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
        sources::pause_app(tx, id)?;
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
    Ok(AppReceipt {
        id: app.id,
        revision,
        published: app.published,
    })
}

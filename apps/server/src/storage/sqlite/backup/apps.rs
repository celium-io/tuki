//! Logical app snapshots. Only the current schema and one row at a time need
//! to be decoded. Review uses the same importer in a private temporary database.
use super::*;
use crate::app_definition::Definition;
use crate::snapshot::AppEntry;
use crate::storage::sqlite::apps as schema;
use std::collections::HashSet;

pub(crate) struct Source {
    pub count: i64,
    records: bool,
    checkpoints: bool,
    exchanges: bool,
}

impl Source {
    pub(crate) fn inspect(db: &Sqlite) -> Result<Option<Self>> {
        // Older profiles may predate records, checkpoints or chat.
        let (apps, records, checkpoints, exchanges): (u32, u32, bool, bool) = db.0.query_row(
            "SELECT count(*) FILTER (WHERE name IN ('apps','app_versions')),
                    count(*) FILTER (WHERE name IN ('app_records','app_record_links')),
                    count(*) FILTER (WHERE name='app_checkpoints'),
                    count(*) FILTER (WHERE name='app_exchanges')
             FROM sqlite_schema WHERE type='table'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        match (apps, records) {
            (0, 0) if !checkpoints && !exchanges => return Ok(None),
            (2, 0) | (2, 2) => (),
            _ => return Err("Incomplete app storage".into()),
        }
        let records = records == 2;
        for table in [
            "app_versions",
            "app_records",
            "app_checkpoints",
            "app_exchanges",
        ] {
            if (table == "app_exchanges" && !exchanges)
                || (table == "app_records" && !records)
                || (table == "app_checkpoints" && !checkpoints)
            {
                continue;
            }
            let orphan: bool = db.0.query_row(
                &format!(
                    "SELECT EXISTS(SELECT 1 FROM {table} WHERE app NOT IN (SELECT id FROM apps))"
                ),
                [],
                |r| r.get(0),
            )?;
            if orphan {
                return Err("Missing app owner".into());
            }
        }
        let count =
            db.0.query_row("SELECT count(*) FROM apps", [], |r| r.get(0))?;
        Ok((count != 0).then_some(Self {
            count,
            records,
            checkpoints,
            exchanges,
        }))
    }

    pub(crate) fn stream(
        &self,
        db: &Sqlite,
        mut write: impl FnMut(AppEntry) -> Result<()>,
    ) -> Result<()> {
        let mut apps =
            db.0.prepare("SELECT id,name,created,revision,published,draft FROM apps ORDER BY id")?;
        let mut versions = db.0.prepare(
            "SELECT version,created,definition FROM app_versions WHERE app=? ORDER BY version",
        )?;
        let mut rows = apps.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let draft: Option<String> = row.get(5)?;
            let records = if self.records {
                db.0.query_row("SELECT count(*) FROM app_records WHERE app=?", [&id], |r| {
                    r.get(0)
                })?
            } else {
                0
            };
            let checkpoints = if self.checkpoints {
                db.0.query_row(
                    "SELECT count(*) FROM app_checkpoints WHERE app=?",
                    [&id],
                    |r| r.get::<_, i64>(0),
                )?
            } else {
                0
            };
            let exchanges: i64 = if self.exchanges {
                db.0.query_row(
                    "SELECT count(*) FROM app_exchanges WHERE app=?",
                    [&id],
                    |row| row.get(0),
                )?
            } else {
                0
            };
            write(AppEntry::App {
                exchanges: (exchanges > 0).then_some(exchanges),
                id: id.clone(),
                name: row.get(1)?,
                created: row.get(2)?,
                revision: row.get(3)?,
                published: row.get(4)?,
                draft: draft.map(|s| serde_json::from_str(&s)).transpose()?,
                records,
                checkpoints: (checkpoints > 0).then_some(checkpoints),
            })?;
            let mut history = versions.query([&id])?;
            while let Some(version) = history.next()? {
                write(AppEntry::Version {
                    app: id.clone(),
                    version: version.get(0)?,
                    created: version.get(1)?,
                    definition: serde_json::from_str(&version.get::<_, String>(2)?)?,
                })?;
            }
            if checkpoints > 0 {
                let mut statement = db.0.prepare(
                    "SELECT revision,definition FROM app_checkpoints WHERE app=? ORDER BY revision",
                )?;
                let mut drafts = statement.query([&id])?;
                while let Some(saved) = drafts.next()? {
                    write(AppEntry::Checkpoint {
                        app: id.clone(),
                        revision: saved.get(0)?,
                        definition: serde_json::from_str(&saved.get::<_, String>(1)?)?,
                    })?;
                }
            }
            if exchanges > 0 {
                let mut statement =
                    db.0.prepare("SELECT exchange FROM app_exchanges WHERE app=? ORDER BY seq")?;
                let mut turns = statement.query([&id])?;
                while let Some(turn) = turns.next()? {
                    write(AppEntry::Exchange {
                        app: id.clone(),
                        exchange: serde_json::from_str(&turn.get::<_, String>(0)?)?,
                    })?;
                }
            }
            if records > 0 {
                let mut statement = db.0.prepare(
                    "SELECT collection,id,revision,trashed,data FROM app_records
                    WHERE app=? ORDER BY collection,id",
                )?;
                let mut items = statement.query([&id])?;
                while let Some(item) = items.next()? {
                    write(AppEntry::Record {
                        app: id.clone(),
                        collection: item.get(0)?,
                        id: item.get(1)?,
                        revision: item.get(2)?,
                        trashed: item.get(3)?,
                        data: serde_json::from_str(&item.get::<_, String>(4)?)?,
                    })?;
                }
            }
        }
        Ok(())
    }
}

pub(crate) struct Target<'a>(pub(super) &'a Connection);

pub(crate) fn load(
    target: Option<Target<'_>>,
    count: i64,
    next: impl FnMut() -> Result<AppEntry>,
) -> Result<()> {
    if count <= 0 {
        return Err("Empty app section".into());
    }
    if let Some(target) = target {
        return target.import(count, next);
    }
    // SQLite deletes an unnamed database on close and can spill pages to disk.
    let mut db = Connection::open("")?;
    db.execute_batch("PRAGMA foreign_keys=ON")?;
    let tx = db.transaction()?;
    schema::open(&tx)?;
    Target(&tx).import(count, next)?;
    tx.commit()?;
    Ok(())
}

fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| uuid.get_version_num() == 4 && uuid.to_string() == id)
}

// An exhausted counter would make the restored item immediately uneditable.
fn valid_revision(revision: i64) -> bool {
    (1..i64::MAX).contains(&revision)
}

fn inserted(rows: usize) -> Result<()> {
    if rows != 1 {
        return Err("Missing restored app data".into());
    }
    Ok(())
}

impl Target<'_> {
    fn import(&self, count: i64, mut next: impl FnMut() -> Result<AppEntry>) -> Result<()> {
        let db = self.0;
        // Published pointers and record references may point forward. SQLite
        // checks all of them when the review or restore transaction commits.
        db.execute_batch("PRAGMA defer_foreign_keys=ON")?;
        for _ in 0..count {
            let AppEntry::App {
                id,
                name,
                created,
                revision,
                published,
                draft,
                records,
                checkpoints,
                exchanges,
            } = next()?
            else {
                return Err("Expected app".into());
            };
            if !valid_id(&id)
                || records < 0
                || exchanges.is_some_and(|n| n < 1 || published.is_none())
                || checkpoints.is_some_and(|n| !(1..=schema::MAX_CHECKPOINTS).contains(&n))
                || created < 0
                || !valid_revision(revision)
                // Creation, publication, each displaced draft and a draft
                // saved after publication all consume separate revisions.
                || published.is_some_and(|n| {
                    n < 1 || n >= revision - i64::from(draft.is_some()) - checkpoints.unwrap_or(0)
                })
                || (published.is_none() && (draft.is_none() || records != 0))
            {
                return Err("Invalid app metadata".into());
            }
            let draft = draft.map(|v| v.to_string());
            inserted(db.execute(
                "INSERT INTO apps(id,name,created,revision,published,draft) VALUES(?,?,?,?,?,?)",
                params![id, name, created, revision, published, draft],
            )?)?;
            let mut current: Option<Definition> = None;
            for number in 1..=published.unwrap_or(0) {
                let AppEntry::Version {
                    app,
                    version,
                    created,
                    definition,
                } = next()?
                else {
                    return Err("Missing app version".into());
                };
                if app != id || version != number || created < 0 {
                    return Err("Invalid app history".into());
                }
                let bytes = definition.to_string();
                current = Some(match current {
                    Some(previous) => previous.revise(bytes.as_bytes())?,
                    None => Definition::parse(bytes.as_bytes())?,
                });
                inserted(db.execute(
                    "INSERT INTO app_versions(app,version,created,definition) VALUES(?,?,?,?)",
                    params![id, version, created, bytes],
                )?)?;
            }
            let pending = draft
                .as_ref()
                .map(|data| match &current {
                    Some(current) => current.revise(data.as_bytes()),
                    None => Definition::parse(data.as_bytes()),
                })
                .transpose()?;
            if current.as_ref().or(pending.as_ref()).map(Definition::name) != Some(&name) {
                return Err("App name does not match definition".into());
            }
            // Prior drafts can predate the published schema. Recheck compatibility
            // against the current publication only when recovering one.
            let mut previous = 0;
            for _ in 0..checkpoints.unwrap_or(0) {
                let AppEntry::Checkpoint {
                    app,
                    revision: saved,
                    definition,
                } = next()?
                else {
                    return Err("Missing app checkpoint".into());
                };
                if app != id || saved <= previous || saved >= revision {
                    return Err("Invalid draft history".into());
                }
                previous = saved;
                let bytes = definition.to_string();
                Definition::parse(bytes.as_bytes())?;
                inserted(db.execute(
                    "INSERT INTO app_checkpoints(app,revision,definition) VALUES(?,?,?)",
                    params![id, saved, bytes],
                )?)?;
            }
            for _ in 0..exchanges.unwrap_or(0) {
                let AppEntry::Exchange { app, exchange } = next()? else {
                    return Err("Missing app exchange".into());
                };
                if app != id {
                    return Err("Incorrect app exchange owner".into());
                }
                schema::save_exchange(db, &id, &exchange)?;
            }
            if let Some(definition) = current {
                for _ in 0..records {
                    self.record(&id, &definition, next()?)?;
                }
            }
        }
        let broken: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM app_record_links l
            JOIN app_records s ON (s.app,s.collection,s.id)=(l.app,l.source_collection,l.source)
            JOIN app_records t ON (t.app,t.collection,t.id)=(l.app,l.target_collection,l.target)
            WHERE s.trashed=0 AND t.trashed=1)",
            [],
            |r| r.get(0),
        )?;
        if broken {
            return Err("Live record refers to deleted target".into());
        }
        Ok(())
    }

    fn record(&self, owner: &str, definition: &Definition, entry: AppEntry) -> Result<()> {
        let AppEntry::Record {
            app,
            collection,
            id,
            revision,
            trashed,
            data,
        } = entry
        else {
            return Err("Missing app record".into());
        };
        if owner != app || !valid_id(&id) || !valid_revision(revision) || (trashed && revision == 1)
        {
            return Err("Invalid record metadata".into());
        }
        definition.validate_record(&collection, &data)?;
        inserted(self.0.execute(
            "INSERT INTO app_records(app,collection,id,revision,trashed,data) VALUES(?,?,?,?,?,?)",
            params![app, collection, id, revision, trashed, data.to_string()],
        )?)?;
        let mut seen = HashSet::new();
        for (kind, target) in definition.references(&collection, &data) {
            if seen.insert((kind, target)) {
                inserted(self.0.execute("INSERT INTO app_record_links(app,source_collection,source,target_collection,target) VALUES(?,?,?,?,?)",
                    params![app,collection,id,kind,target])?)?;
            }
        }
        Ok(())
    }
}

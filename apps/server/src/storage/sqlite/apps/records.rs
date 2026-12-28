//! Record revisions belong to individual rows. Every operation resolves its
//! view against the current publication in the same transaction as the data.
use super::*;
use crate::app_definition::{Action, View};
use crate::storage::{RecordChange, RecordOperation, RecordQuery};
use std::collections::HashSet;

pub(super) fn open(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_records(
            app TEXT NOT NULL REFERENCES apps(id),
            collection TEXT NOT NULL,
            id TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK(revision > 0),
            trashed INTEGER NOT NULL CHECK(trashed IN (0,1)),
            data TEXT NOT NULL,
            PRIMARY KEY(app,collection,id)) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS app_record_page ON app_records(app,collection,trashed,id);
         CREATE TABLE IF NOT EXISTS app_record_links(
            app TEXT NOT NULL,
            source_collection TEXT NOT NULL,
            source TEXT NOT NULL,
            target_collection TEXT NOT NULL,
            target TEXT NOT NULL,
            PRIMARY KEY(app,source_collection,source,target_collection,target),
            FOREIGN KEY(app,source_collection,source)
                REFERENCES app_records(app,collection,id) ON DELETE CASCADE,
            FOREIGN KEY(app,target_collection,target)
                REFERENCES app_records(app,collection,id)) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS app_record_incoming ON app_record_links(app,target_collection,target);",
    )?;
    Ok(())
}

pub(in crate::storage::sqlite) fn execute(
    db: &mut Connection,
    app: &str,
    published: i64,
    view: &str,
    operation: RecordOperation,
) -> Result<Value> {
    let behavior = match operation {
        RecordOperation::Read { .. } | RecordOperation::List(_) => TransactionBehavior::Deferred,
        RecordOperation::Create(_) | RecordOperation::Change { .. } => {
            TransactionBehavior::Immediate
        }
    };
    let tx = db.transaction_with_behavior(behavior)?;
    let current: Option<i64> =
        tx.query_row("SELECT published FROM apps WHERE id=?", [app], |r| r.get(0))?;
    if current != Some(published) {
        return Err("Reload the published app".into());
    }
    let definition = version(&tx, app, published)?;
    let records = Collection {
        db: &tx,
        app,
        view: definition.view(view)?,
        definition: &definition,
    };
    let result = match operation {
        RecordOperation::Read { id } => {
            let record = records.load(&id)?;
            if record.trashed {
                records.view.require(Action::Delete {})?;
            }
            records.project(&record)?
        }
        RecordOperation::List(query) => records.list(query)?,
        RecordOperation::Create(data) => {
            records.view.require(Action::Create {})?;
            let fields = data.as_object().ok_or("Expected record fields")?;
            records.check_visible(fields.keys())?;
            let record = Record {
                id: Uuid::new_v4().to_string(),
                revision: 1,
                trashed: false,
                data,
            };
            let projected = records.project(&record)?;
            if tx.execute("INSERT INTO app_records(app,collection,id,revision,trashed,data) VALUES(?,?,?,1,0,?)",
                params![app,records.view.collection,record.id,record.data.to_string()])? != 1 {
                return Err("Record creation failed".into());
            }
            records.link(&record)?;
            projected
        }
        RecordOperation::Change {
            id,
            expected,
            change,
        } => records.change(&id, expected, change)?,
    };
    tx.commit()?;
    Ok(result)
}

struct Collection<'a> {
    db: &'a Connection,
    app: &'a str,
    definition: &'a Definition,
    view: &'a View,
}

struct Record {
    id: String,
    revision: i64,
    trashed: bool,
    data: Value,
}

impl Record {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        let data: String = row.get(3)?;
        Ok(Self {
            id: row.get(0)?,
            revision: row.get(1)?,
            trashed: row.get(2)?,
            data: serde_json::from_str(&data).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    3,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })?,
        })
    }
}

impl Collection<'_> {
    fn list(&self, query: RecordQuery) -> Result<Value> {
        let limit = query.limit.unwrap_or(50);
        if !(1..=50).contains(&limit) {
            return Err("Expected a page of 1 to 50 records".into());
        }
        if query.trash {
            self.view.require(Action::Delete {})?;
        }
        let mut filter_path = None;
        let mut filter_value = None;
        if let Some((field, value)) = &query.filter {
            self.definition
                .visible_scalar(self.view, field, Some(value))?;
            filter_path = Some(format!("$.{field}"));
            filter_value = Some(value.to_string());
        }
        let anchor = if let Some(cursor) = query.after {
            let row = self.load(&cursor.id)?;
            if row.revision != cursor.revision
                || row.trashed != query.trash
                || query
                    .filter
                    .as_ref()
                    .is_some_and(|(k, v)| row.data.get(k) != Some(v))
            {
                return Err("Record page changed. Restart the query.".into());
            }
            Some(row)
        } else {
            None
        };
        let after = anchor.as_ref().map_or("", |r| r.id.as_str());
        let mut path = None;
        let mut key = None;
        // Keep the ordinary ID walk on the page index. For a field sort the
        // presence bit distinguishes missing values from zero and empty text.
        let order = if let Some(sort) = query.sort {
            self.definition
                .visible_scalar(self.view, &sort.field, None)?;
            path = Some(format!("$.{}", sort.field));
            key = anchor
                .as_ref()
                .and_then(|r| r.data.get(&sort.field))
                .map(Value::to_string);
            let (cmp, dir) = if sort.descending {
                ("<", "DESC")
            } else {
                (">", "ASC")
            };
            format!(
                "(?6='' OR (k IS NOT NULL,coalesce(k,0),id) {cmp}
                       (?9 IS NOT NULL,coalesce(json_extract(?9,'$'),0),?6))
                     ORDER BY k {dir},id {dir}"
            )
        } else {
            "id > ?6 ORDER BY id".to_owned()
        };
        let sql = format!(
            "SELECT id,revision,trashed,data,json_extract(data,?7) AS k FROM app_records
            WHERE app=?1 AND collection=?2 AND trashed=?3
            AND (?4 IS NULL OR json_extract(data,?4)=json_extract(?5,'$'))
            AND {order} LIMIT ?8"
        );
        let mut statement = self.db.prepare(&sql)?;
        let count = limit + 1;
        let mut args: Vec<&dyn rusqlite::ToSql> = vec![
            &self.app,
            &self.view.collection,
            &query.trash,
            &filter_path,
            &filter_value,
            &after,
            &path,
            &count,
        ];
        if path.is_some() {
            args.push(&key);
        }
        let mut rows = statement.query(&args[..])?;
        let mut items = Vec::new();
        let mut next = Value::Null;
        while let Some(row) = rows.next()? {
            if items.len() == limit as usize {
                let last: &Value = &items[items.len() - 1];
                next = json!({"id":last["id"],"revision":last["revision"]});
                break;
            }
            items.push(self.project(&Record::read(row)?)?);
        }
        Ok(json!({"items":items,"next":next}))
    }

    fn load(&self, id: &str) -> Result<Record> {
        Ok(self.db.query_row("SELECT id,revision,trashed,data FROM app_records WHERE app=? AND collection=? AND id=?",
            params![self.app,self.view.collection,id], Record::read)?)
    }

    fn project(&self, record: &Record) -> Result<Value> {
        let cells = self.definition.project(&self.view.id, &record.data)?;
        let fields: serde_json::Map<_, _> = cells
            .into_iter()
            .filter_map(|cell| Some((cell.id.to_owned(), cell.value?.clone())))
            .collect();
        Ok(
            json!({"id":record.id,"revision":record.revision,"trashed":record.trashed,"fields":fields}),
        )
    }

    fn check_visible<'a>(&self, mut fields: impl Iterator<Item = &'a String>) -> Result<()> {
        if fields.any(|field| !self.view.visible(field)) {
            return Err("Unknown or hidden field".into());
        }
        Ok(())
    }

    fn change(&self, id: &str, expected: i64, change: RecordChange) -> Result<Value> {
        let mut record = self.load(id)?;
        if record.revision != expected {
            return Err("Record changed. Reload before editing.".into());
        }
        if record.trashed != matches!(change, RecordChange::Restore | RecordChange::Purge) {
            return Err("Record unavailable for this action".into());
        }
        match change {
            RecordChange::Edit { set, clear } => {
                self.view.require(Action::Edit {})?;
                self.check_visible(set.keys().chain(&clear))?;
                if set.is_empty() && clear.is_empty() {
                    return Err("Empty record edit".into());
                }
                let fields = record
                    .data
                    .as_object_mut()
                    .ok_or("Expected record fields")?;
                for key in clear {
                    if set.contains_key(&key) || fields.remove(&key).is_none() {
                        return Err("Invalid field removal".into());
                    }
                }
                fields.extend(set);
            }
            RecordChange::SetFlag { field, value } => {
                self.view.require(Action::Toggle {
                    field: field.clone(),
                })?;
                record
                    .data
                    .as_object_mut()
                    .ok_or("Expected record fields")?
                    .insert(field, Value::Bool(value));
            }
            RecordChange::Delete => {
                self.view.require(Action::Delete {})?;
                let used: bool = self.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM app_record_links l JOIN app_records r
                     ON (r.app,r.collection,r.id)=(l.app,l.source_collection,l.source)
                     WHERE l.app=? AND l.target_collection=? AND l.target=? AND NOT r.trashed
                     AND (r.collection,r.id) != (l.target_collection,l.target))",
                    params![self.app, self.view.collection, id],
                    |r| r.get(0),
                )?;
                if used {
                    return Err("Record is still in use".into());
                }
                record.trashed = true;
            }
            RecordChange::Restore => {
                self.view.require(Action::Delete {})?;
                record.trashed = false;
            }
            RecordChange::Purge => {
                self.view.require(Action::Purge {})?;
                // The target foreign key protects references even from the bin.
                if self.db.execute(
                    "DELETE FROM app_records WHERE app=? AND collection=? AND id=?",
                    params![self.app, self.view.collection, id],
                )? != 1
                {
                    return Err("Record deletion failed".into());
                }
                return Ok(json!({"id":id,"purged":true}));
            }
        }
        record.revision = record
            .revision
            .checked_add(1)
            .ok_or("Record revision limit reached")?;
        let projected = self.project(&record)?;
        if self.db.execute("UPDATE app_records SET revision=?,trashed=?,data=? WHERE app=? AND collection=? AND id=?",
            params![record.revision,record.trashed,record.data.to_string(),self.app,self.view.collection,id])? != 1 {
            return Err("Record update failed".into());
        }
        if !record.trashed {
            let source = params![self.app, self.view.collection, id];
            self.db.execute(
                "DELETE FROM app_record_links WHERE app=? AND source_collection=? AND source=?",
                source,
            )?;
            let remaining: bool = self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_record_links
                 WHERE app=? AND source_collection=? AND source=?)",
                source,
                |r| r.get(0),
            )?;
            if remaining {
                return Err("Record link removal failed".into());
            }
            self.link(&record)?;
        }
        Ok(projected)
    }

    // Different fields may point to the same row. Keep one edge until the last
    // such reference disappears. Restoring a record rechecks all its targets.
    fn link(&self, record: &Record) -> Result<()> {
        let mut seen = HashSet::new();
        for (collection, id) in self
            .definition
            .references(&self.view.collection, &record.data)
        {
            if seen.insert((collection,id)) && self.db.execute(
                "INSERT INTO app_record_links(app,source_collection,source,target_collection,target)
                 SELECT app,?,?,collection,id FROM app_records
                 WHERE app=? AND collection=? AND id=? AND trashed=0",
                params![self.view.collection,record.id,self.app,collection,id])? != 1 {
                return Err("Referenced record unavailable".into());
            }
        }
        Ok(())
    }
}

//! Record revisions belong to individual rows. Every operation resolves its
//! view against the current publication in the same transaction as the data.
use super::*;
use crate::app_definition::{Action, Kind, View, ViewRules};
use crate::storage::ProjectedRow;
use crate::storage::{Comparison, RecordChange, RecordFilter, RecordOperation, RecordQuery};
use rusqlite::{params_from_iter, types::Value as SqlValue};
use serde::Deserialize;
use std::collections::HashSet;
use tuki_protocol::{AppRow, AppRowKey, AppValue};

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
) -> Result<AppResult> {
    let behavior = match operation {
        RecordOperation::Read { .. }
        | RecordOperation::List(_)
        | RecordOperation::Summary { .. } => TransactionBehavior::Deferred,
        RecordOperation::Create(_) | RecordOperation::Change { .. } => {
            TransactionBehavior::Immediate
        }
    };
    let tx = db.transaction_with_behavior(behavior)?;
    let definition = super::published(&tx, app, published)?;
    let result = run(&tx, app, &definition, view, operation)?;
    tx.commit()?;
    Ok(result)
}

// Reuse the same snapshot and prepared lookup for all selected IDs. Validate
// the stored fields too, even though the prompt only carries keys.
pub(super) fn check_selection(
    db: &Connection,
    app: &str,
    definition: &Definition,
    view: &str,
    rows: &[AppRowKey],
) -> Result<()> {
    let view = definition
        .view(view)
        .map_err(|_| "Reopen the current app view.")?;
    if rows.len() > 50 {
        return Err("Invalid selection".into());
    }
    let mut seen = HashSet::new();
    let mut stmt = db.prepare(
        "SELECT id,revision,trashed,data FROM app_records WHERE app=? AND collection=? AND id=?",
    )?;
    for row in rows {
        if !seen.insert(&row.id) {
            return Err("Duplicate selection.".into());
        }
        let current = stmt
            .query_row(params![app, view.collection, row.id], Record::read)
            .optional()?;
        let Some(record) = current.filter(|r| !r.trashed && r.revision == row.revision) else {
            return Err("Selection changed. Select the records again.".into());
        };
        definition.validate_record(&view.collection, &record.data)?;
    }
    Ok(())
}

pub(super) fn run(
    db: &Connection,
    app: &str,
    definition: &Definition,
    view: &str,
    operation: RecordOperation,
) -> Result<AppResult> {
    let records = Collection {
        db,
        app,
        view: definition.view(view)?,
        definition,
    };
    let result = match operation {
        RecordOperation::Read { id } => {
            let record = records.load(&id)?;
            if record.trashed {
                records.view.require(Action::Delete {})?;
            }
            AppResult::Row(records.project(&record)?)
        }
        RecordOperation::List(query) => records.list(query)?,
        RecordOperation::Summary { filters, field } => {
            AppResult::Data(records.summary(&filters, field.as_deref())?)
        }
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
            if db.execute("INSERT INTO app_records(app,collection,id,revision,trashed,data) VALUES(?,?,?,1,0,?)",
                params![app,records.view.collection,record.id,record.data.to_string()])? != 1 {
                return Err("Record creation failed".into());
            }
            records.link(&record)?;
            AppResult::Row(projected)
        }
        RecordOperation::Change {
            id,
            expected,
            change,
        } => records.change(&id, expected, change)?,
    };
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

// All user-supplied data, including JSON paths, is bound separately from SQL.
struct Selection {
    condition: String,
    args: Vec<SqlValue>,
}

impl Selection {
    fn bind(&mut self, value: impl Into<SqlValue>) -> String {
        self.args.push(value.into());
        format!("?{}", self.args.len())
    }
}

impl Collection<'_> {
    fn select(&self, trash: bool, filters: &[RecordFilter]) -> Result<Selection> {
        if filters.len() > 8 {
            return Err("Too many filters".into());
        }
        let mut selection = Selection {
            condition: "app=?1 AND collection=?2 AND trashed=?3".into(),
            args: vec![
                self.app.to_owned().into(),
                self.view.collection.clone().into(),
                trash.into(),
            ],
        };
        for filter in filters {
            let kind =
                self.definition
                    .visible_scalar(self.view, &filter.field, Some(&filter.value))?;
            let path = selection.bind(format!("$.{}", filter.field));
            let value = selection.bind(filter.value.to_string());
            let cell = format!("json_extract(data,{path})");
            let arg = format!("json_extract({value},'$')");
            let numeric = matches!(kind, Kind::Money { .. } | Kind::Integer {});
            let predicate = match filter.op {
                Comparison::Eq => format!("{cell}={arg}"),
                Comparison::Contains if matches!(kind, Kind::Text {}) && filter.value != "" => {
                    format!("instr(lower({cell}),lower({arg}))>0")
                }
                Comparison::Lt if numeric => format!("{cell}<{arg}"),
                Comparison::Lte if numeric => format!("{cell}<={arg}"),
                Comparison::Gt if numeric => format!("{cell}>{arg}"),
                Comparison::Gte if numeric => format!("{cell}>={arg}"),
                _ => return Err("Invalid comparison".into()),
            };
            selection.condition.push_str(" AND ");
            selection.condition.push_str(&predicate);
        }
        Ok(selection)
    }

    fn summary(&self, filters: &[RecordFilter], field: Option<&str>) -> Result<Value> {
        let mut selection = self.select(false, filters)?;
        let Some(field) = field else {
            let sql = format!(
                "SELECT count(*) FROM app_records WHERE {}",
                selection.condition
            );
            let count: i64 = self
                .db
                .query_row(&sql, params_from_iter(selection.args), |r| r.get(0))?;
            return Ok(json!({"count":count}));
        };
        let kind = self.definition.visible_scalar(self.view, field, None)?;
        if !matches!(kind, Kind::Money { .. } | Kind::Integer {}) {
            return Err("Expected numeric field".into());
        }
        let path = selection.bind(format!("$.{field}"));
        let sql = format!(
            "SELECT json_extract(data,{path}) FROM app_records WHERE {}",
            selection.condition
        );
        // Stream one column. SQLite sum can overflow i64, and total rounds to f64.
        let mut stmt = self.db.prepare(&sql)?;
        let mut rows = stmt.query(params_from_iter(selection.args))?;
        let (mut count, mut values, mut sum) = (0_i64, 0_i64, 0_i128);
        let (mut min, mut max) = (i64::MAX, i64::MIN);
        while let Some(row) = rows.next()? {
            count += 1;
            if let Some(value) = row.get::<_, Option<i64>>(0)? {
                values += 1;
                sum += i128::from(value);
                min = min.min(value);
                max = max.max(value);
            }
        }
        let mut result = json!({"field":field,"kind":kind,"count":count,"values":values,
            "sum":null,"min":null,"max":null,"average":null});
        if values > 0 {
            result["sum"] = json!(sum.to_string());
            result["min"] = json!(min);
            result["max"] = json!(max);
            result["average"] = json!(sum as f64 / values as f64);
        }
        Ok(result)
    }

    fn list(&self, query: RecordQuery) -> Result<AppResult> {
        let limit = query.limit.unwrap_or(50);
        if !(1..=50).contains(&limit) {
            return Err("Expected a page of 1 to 50 records".into());
        }
        if query.trash {
            self.view.require(Action::Delete {})?;
        }
        let mut selection = self.select(query.trash, &query.filters)?;
        let anchor = if let Some(cursor) = query.after {
            let sql = format!(
                "SELECT id,revision,trashed,data FROM app_records WHERE {} AND id=? AND revision=?",
                selection.condition
            );
            let anchor = [
                SqlValue::Text(cursor.id),
                SqlValue::Integer(cursor.revision),
            ];
            let args = selection.args.iter().chain(&anchor);
            let row = self
                .db
                .query_row(&sql, params_from_iter(args), Record::read)
                .optional()?
                .ok_or("Record page changed. Restart the query.")?;
            Some(row)
        } else {
            None
        };
        let after = selection.bind(
            anchor
                .as_ref()
                .map_or_else(String::new, |row| row.id.clone()),
        );
        let mut column = "NULL".to_owned();
        // Keep the ordinary ID walk on the page index. For a field sort the
        // presence bit distinguishes missing values from zero and empty text.
        let order = if let Some(sort) = query.sort {
            self.definition
                .visible_scalar(self.view, &sort.field, None)?;
            let path = selection.bind(format!("$.{}", sort.field));
            column = format!("json_extract(data,{path})");
            let key = selection.bind(
                anchor
                    .as_ref()
                    .and_then(|r| r.data.get(&sort.field))
                    .map(Value::to_string),
            );
            let (cmp, dir) = if sort.descending {
                ("<", "DESC")
            } else {
                (">", "ASC")
            };
            format!(
                "({after}='' OR (k IS NOT NULL,coalesce(k,0),id) {cmp}
                       ({key} IS NOT NULL,coalesce(json_extract({key},'$'),0),{after}))
                     ORDER BY k {dir},id {dir}"
            )
        } else {
            format!("id > {after} ORDER BY id")
        };
        let count = selection.bind(limit + 1);
        let sql = format!(
            "SELECT id,revision,trashed,data,{column} AS k FROM app_records
             WHERE {} AND {order} LIMIT {count}",
            selection.condition
        );
        let mut statement = self.db.prepare(&sql)?;
        let mut rows = statement.query(params_from_iter(selection.args))?;
        let mut items = Vec::new();
        let mut next = None;
        while let Some(row) = rows.next()? {
            if items.len() == limit as usize {
                let last: &ProjectedRow = &items[items.len() - 1];
                next = Some(AppRowKey {
                    id: last.row.id.clone(),
                    revision: last.row.revision,
                });
                break;
            }
            items.push(self.project(&Record::read(row)?)?);
        }
        Ok(AppResult::Rows { items, next })
    }

    fn load(&self, id: &str) -> Result<Record> {
        Ok(self.db.query_row("SELECT id,revision,trashed,data FROM app_records WHERE app=? AND collection=? AND id=?",
            params![self.app,self.view.collection,id], Record::read)?)
    }

    fn project(&self, record: &Record) -> Result<ProjectedRow> {
        let mut fields = std::collections::BTreeMap::new();
        for cell in self.definition.project(&self.view.id, &record.data)? {
            if let Some(value) = cell.value {
                fields.insert(cell.id.to_owned(), AppValue::deserialize(value)?);
            }
        }
        Ok(ProjectedRow {
            row: AppRow {
                id: record.id.clone(),
                revision: record.revision,
                fields,
            },
            trashed: record.trashed,
        })
    }

    fn check_visible<'a>(&self, mut fields: impl Iterator<Item = &'a String>) -> Result<()> {
        if fields.any(|field| !self.view.visible(field)) {
            return Err("Unknown or hidden field".into());
        }
        Ok(())
    }

    fn change(&self, id: &str, expected: i64, change: RecordChange) -> Result<AppResult> {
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
                return Ok(AppResult::Data(json!({"id":id,"purged":true})));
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
        Ok(AppResult::Row(projected))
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

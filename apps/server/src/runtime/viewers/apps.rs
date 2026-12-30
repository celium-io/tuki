//! Host-only, on-demand app pages. Never include records or drafts in chat patches.
use crate::app_definition::Definition;
use crate::runtime::{Hub, LabFeature, Result, uuid};
use crate::storage::{
    AppChange, AppOperation, AppResult, RecordChange, RecordOperation, RecordQuery,
};
use tuki_protocol::{AppCommand, AppPage, AppRecords, AppReply, AppRowKey, AppRows, RecordReply};

fn records(change: AppRecords) -> Result<RecordOperation> {
    let update = |row: AppRowKey, change| RecordOperation::Change {
        id: row.id,
        expected: row.revision,
        change,
    };
    Ok(match change {
        AppRecords::List { trash, after } => RecordOperation::List(RecordQuery {
            trash,
            after,
            limit: Some(30),
            ..Default::default()
        }),
        AppRecords::Create { fields } => RecordOperation::Create(serde_json::to_value(fields)?),
        AppRecords::Edit { row, set, clear } => update(
            row,
            RecordChange::Edit {
                set: set
                    .into_iter()
                    .map(|(k, v)| Ok((k, serde_json::to_value(v)?)))
                    .collect::<Result<_>>()?,
                clear,
            },
        ),
        AppRecords::SetFlag { row, field, value } => {
            update(row, RecordChange::SetFlag { field, value })
        }
        AppRecords::Delete { row } => update(row, RecordChange::Delete),
        AppRecords::Restore { row } => update(row, RecordChange::Restore),
    })
}

impl Hub {
    pub(super) async fn personal_apps(
        self: &std::sync::Arc<Self>,
        action: AppCommand,
    ) -> Result<AppReply> {
        self.data.lock().await.require_lab(LabFeature::Apps)?;
        let publish = matches!(action, AppCommand::Publish { .. });
        let op = match action {
            AppCommand::Chat { target, action } => {
                return self.app_chat(target, action).await.map(AppReply::Chat);
            }
            AppCommand::List { after } => AppOperation::Apps { after },
            AppCommand::Open {
                app,
                revision,
                draft,
            } => {
                let data = self.store.read_app(app).await?;
                if data.revision != revision {
                    return Err("App changed. Reopen it from Apps.".into());
                }
                let definition = if draft { data.draft } else { data.current }
                    .ok_or("This version is unavailable.")?;
                return Ok(AppReply::Open(AppPage {
                    name: definition.name().into(),
                    views: definition.visible_views(),
                }));
            }
            AppCommand::CreateDraft {
                name,
                fields,
                layout,
            } => AppOperation::CreateApp {
                definition: Definition::starter(name, fields, layout)?,
            },
            AppCommand::Publish { app, revision } => AppOperation::ChangeApp {
                id: app,
                expected: revision,
                change: AppChange::Publish,
            },
            AppCommand::Records { target, change } => AppOperation::Records {
                app: target.app,
                published: target.published,
                view: target.view,
                operation: records(change)?,
            },
        };
        let reply = match self.store.app(op).await? {
            AppResult::Catalog(entries) => {
                return Ok(AppReply::List(
                    entries
                        .into_iter()
                        .map(|entry| entry.summary)
                        .collect::<Vec<_>>(),
                ));
            }
            AppResult::Rows { items, next } => {
                return Ok(AppReply::Records(RecordReply::List(AppRows {
                    items: items.into_iter().map(|r| r.row).collect(),
                    next,
                })));
            }
            AppResult::Receipt(receipt) if publish => AppReply::Publish(receipt),
            AppResult::Receipt(receipt) => AppReply::CreateDraft(receipt),
            AppResult::Row(_) => AppReply::Records(RecordReply::Changed),
            _ => return Err("Unexpected app response".into()),
        };
        self.data.lock().await.apps_revision = uuid();
        self.notify();
        Ok(reply)
    }
}

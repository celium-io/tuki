//! Host-only, on-demand app pages. Never include records or drafts in chat patches.
use crate::app_definition::Definition;
use crate::runtime::{Hub, LabFeature, Result, Value, uuid};
use crate::storage::{
    AppChange, Operation, RecordChange, RecordCursor, RecordOperation, RecordQuery,
};
use tuki_protocol::{AppCommand, AppPage, AppReceipt, AppRecords, AppRowKey, AppRows, AppSummary};

fn records(change: AppRecords) -> Result<RecordOperation> {
    let update = |row: AppRowKey, change| RecordOperation::Change {
        id: row.id,
        expected: row.revision,
        change,
    };
    Ok(match change {
        AppRecords::List { trash, after } => RecordOperation::List(RecordQuery {
            trash,
            after: after.map(|row| RecordCursor {
                id: row.id,
                revision: row.revision,
            }),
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
        viewer: &mut super::Viewer,
        action: AppCommand,
    ) -> Result<Value> {
        self.data.lock().await.require_lab(LabFeature::Apps)?;
        let write = match action {
            AppCommand::Builder { action } => return self.app_builder(viewer, action).await,
            AppCommand::Chat { target, action } => return self.app_chat(target, action).await,
            AppCommand::List { after } => {
                let apps: Vec<AppSummary> =
                    serde_json::from_value(self.store.run(Operation::Apps { after }).await?)?;
                return Ok(serde_json::to_value(apps)?);
            }
            AppCommand::Open {
                app,
                revision,
                draft,
            } => {
                let data = self.store.run(Operation::ReadApp { id: app }).await?;
                if data["revision"] != revision {
                    return Err("App changed. Reopen it from Apps.".into());
                }
                let document = &data[if draft { "draft" } else { "current" }];
                if document.is_null() {
                    return Err("This version is unavailable.".into());
                }
                let definition = Definition::parse(&serde_json::to_vec(document)?)?;
                return Ok(serde_json::to_value(AppPage {
                    name: definition.name().into(),
                    views: definition.visible_views(),
                })?);
            }
            AppCommand::CreateDraft {
                name,
                fields,
                layout,
            } => Operation::CreateApp {
                definition: Definition::starter(name, fields, layout)?,
            },
            AppCommand::Publish { app, revision } => Operation::ChangeApp {
                id: app,
                expected: revision,
                change: AppChange::Publish,
            },
            AppCommand::Records { target, change } => {
                let operation = records(change)?;
                let list = matches!(operation, RecordOperation::List(_));
                let op = Operation::Records {
                    app: target.app,
                    published: target.published,
                    view: target.view,
                    operation,
                };
                if list {
                    let page: AppRows = serde_json::from_value(self.store.run(op).await?)?;
                    return Ok(serde_json::to_value(page)?);
                }
                op
            }
        };
        self.write_app(write).await
    }

    pub(super) async fn write_app(&self, write: Operation) -> Result<Value> {
        let record = matches!(write, Operation::Records { .. });
        let receipt = self.store.run(write).await?;
        self.data.lock().await.apps_revision = uuid();
        self.notify();
        if record {
            return Ok(Value::Null);
        }
        let receipt: AppReceipt = serde_json::from_value(receipt)?;
        Ok(serde_json::to_value(receipt)?)
    }
}

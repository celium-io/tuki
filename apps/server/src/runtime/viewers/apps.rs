//! Host-only, on-demand app pages. Never include records or drafts in chat patches.
use crate::app_definition::Definition;
use crate::runtime::{Hub, LabFeature, Result, uuid};
use crate::storage::{
    AppChange, Operation, RecordChange, RecordCursor, RecordOperation, RecordQuery,
};
use tuki_protocol::{
    AppCommand, AppPage, AppReceipt, AppRecords, AppReply, AppRowKey, AppRows, AppSummary,
    RecordReply,
};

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
        action: AppCommand,
    ) -> Result<AppReply> {
        self.data.lock().await.require_lab(LabFeature::Apps)?;
        let publish = matches!(action, AppCommand::Publish { .. });
        let write = match action {
            AppCommand::Chat { target, action } => {
                return self.app_chat(target, action).await.map(AppReply::Chat);
            }
            AppCommand::List { after } => {
                let apps: Vec<AppSummary> =
                    serde_json::from_value(self.store.run(Operation::Apps { after }).await?)?;
                return Ok(AppReply::List(apps));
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
                return Ok(AppReply::Open(AppPage {
                    name: definition.name().into(),
                    views: definition.visible_views(),
                }));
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
                    return Ok(AppReply::Records(RecordReply::List(page)));
                }
                op
            }
        };
        let record = matches!(write, Operation::Records { .. });
        let receipt = self.store.run(write).await?;
        self.data.lock().await.apps_revision = uuid();
        self.notify();
        if record {
            return Ok(AppReply::Records(RecordReply::Changed));
        }
        let receipt: AppReceipt = serde_json::from_value(receipt)?;
        Ok(if publish {
            AppReply::Publish(receipt)
        } else {
            AppReply::CreateDraft(receipt)
        })
    }
}

//! Host-only, on-demand app pages. Never include records or drafts in chat patches.
use crate::app_definition::Definition;
use crate::runtime::{Hub, LabFeature, Result, uuid};
use crate::storage::{
    AppChange, AppOperation, AppResult, RecordChange, RecordOperation, RecordQuery,
};
use tuki_protocol::{
    AppCommand, AppPage, AppReceipt, AppRecords, AppReply, AppRowKey, AppRows, RecordReply,
    WorkspaceReply,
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
        viewer: &mut super::Viewer,
        action: AppCommand,
    ) -> Result<WorkspaceReply> {
        self.data.lock().await.require_lab(LabFeature::Apps)?;
        let publish = matches!(action, AppCommand::Publish { .. });
        let op = match action {
            AppCommand::Source { target, action } => {
                let hub = self.clone();
                let review = viewer.source_review.clone();
                let preview = matches!(action, tuki_protocol::AppSourceAction::Preview { .. });
                let request = async move {
                    let page = hub.app_source(target, action, review).await?;
                    Ok(AppReply::Source(page).into())
                };
                if !preview {
                    return request.await;
                }
                viewer.source = Some(Box::pin(request));
                return Ok(WorkspaceReply::Empty);
            }
            AppCommand::Builder { action } => return self.app_builder(viewer, action).await,
            AppCommand::Chat {
                target,
                conversation,
                action,
            } => {
                return self
                    .app_chat(target, conversation, action)
                    .await
                    .map(AppReply::Chat)
                    .map(Into::into);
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
                })
                .into());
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
        self.execute_app(
            op,
            if publish {
                AppReply::Publish
            } else {
                AppReply::CreateDraft
            },
        )
        .await
        .map(Into::into)
    }

    pub(super) async fn execute_app(
        &self,
        op: AppOperation,
        receipt: impl FnOnce(AppReceipt) -> AppReply,
    ) -> Result<AppReply> {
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
            AppResult::Receipt(saved) => receipt(saved),
            AppResult::Row(_) => AppReply::Records(RecordReply::Changed),
            _ => return Err("Unexpected app response".into()),
        };
        self.data.lock().await.apps_revision = uuid();
        self.notify();
        Ok(reply)
    }
}

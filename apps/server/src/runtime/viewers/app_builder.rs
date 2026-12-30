//! Only the local editor saves designs. A provider turn has no commit step.
use super::Viewer;
use crate::{
    app_definition::Definition,
    mcp::apps::{self, Role},
    runtime::{Arc, Hub, LabFeature, Result, Value, agent_tools, apps::scripted, json},
    storage::{AppChange, AppDocument, AppOperation, AppResult},
};
use tuki_protocol::{AppBuilderAction as Action, AppEditor, AppHistory, AppRevision};

// Viewer dispatch normally parses through Value. Inspect the original save too:
// reserializing it would discard duplicate keys and accept positional structs.
pub(super) fn valid_save(frame: &str) -> bool {
    use serde::Deserialize;
    #[derive(Deserialize)]
    struct Frame<'a> {
        #[serde(borrow)]
        command: ActionEnvelope<'a>,
    }
    #[derive(Deserialize)]
    struct ActionEnvelope<'a> {
        #[serde(borrow)]
        action: BuilderEnvelope<'a>,
    }
    #[derive(Deserialize)]
    struct BuilderEnvelope<'a> {
        #[serde(borrow)]
        action: Save<'a>,
    }
    #[derive(Deserialize)]
    struct Save<'a> {
        #[serde(borrow)]
        definition: &'a serde_json::value::RawValue,
    }
    serde_json::from_str::<Frame>(frame).is_ok_and(|frame| {
        Definition::parse(frame.command.action.action.definition.get().as_bytes()).is_ok()
    })
}

fn change(target: AppRevision, change: AppChange) -> AppOperation {
    AppOperation::ChangeApp {
        id: target.app,
        expected: target.revision,
        change,
    }
}

impl Hub {
    async fn editor_source(&self, target: &AppRevision) -> Result<AppDocument> {
        let app = self.store.read_app(target.app.clone()).await?;
        if app.revision != target.revision {
            return Err("App changed. Reopen it from Apps.".into());
        }
        Ok(app)
    }

    pub(super) async fn app_builder(
        self: &Arc<Self>,
        viewer: &mut Viewer,
        action: Action,
    ) -> Result<Value> {
        let write = match action {
            Action::Open { target } => {
                let (current, draft) = match target {
                    Some(target) => {
                        let source = self.editor_source(&target).await?;
                        (source.current, source.draft)
                    }
                    None => (None, None),
                };
                return Ok(serde_json::to_value(AppEditor {
                    draft: draft.map(Definition::into_design),
                    current: current.map(Definition::into_design),
                    available: scripted().is_some(),
                })?);
            }
            Action::History { target, before } => {
                let id = target.app.clone();
                let AppResult::Data(versions) = self
                    .store
                    .app(AppOperation::AppHistory {
                        id: id.clone(),
                        before,
                    })
                    .await?
                else {
                    return Err("Missing app history".into());
                };
                let AppResult::Data(drafts) =
                    self.store.app(AppOperation::DraftHistory { id }).await?
                else {
                    return Err("Missing draft history".into());
                };
                self.editor_source(&target).await?;
                return Ok(serde_json::to_value(AppHistory {
                    drafts: serde_json::from_value(drafts)?,
                    versions: serde_json::from_value(versions)?,
                })?);
            }
            Action::PreviewVersion { target, version } => {
                let source = self.editor_source(&target).await?;
                let current = source.current.ok_or("This version is unavailable.")?;
                let AppResult::Definition(earlier) = self
                    .store
                    .app(AppOperation::ReadAppVersion {
                        id: target.app,
                        version,
                    })
                    .await?
                else {
                    return Err("This version is unavailable.".into());
                };
                return Ok(serde_json::to_value(current.restore(&earlier)?)?);
            }
            Action::Suggest {
                target,
                id,
                text,
                history,
            } => {
                let command = scripted().ok_or("No verified app builder is available.")?;
                if uuid::Uuid::parse_str(&id).is_err()
                    || text.trim().is_empty()
                    || text.len() > 12000
                    || history.len() > 10
                {
                    return Err("Check the builder message.".into());
                }
                let role = match target {
                    None => Role::NewApp,
                    Some(t) => Role::Builder {
                        id: t.app,
                        revision: t.revision,
                    },
                };
                let prompt = json!({"message":text, "history":history});
                let mut filtered = prompt.clone();
                agent_tools::secrets::redact(&mut filtered);
                if prompt != filtered || prompt.to_string().len() > 32_000 {
                    return Err("Shorten the message and remove credentials.".into());
                }
                let (stop, stopped) = tokio::sync::oneshot::channel();
                let mut data = self.data.lock().await;
                data.require_lab(LabFeature::Apps)?;
                if data
                    .app_builder
                    .as_ref()
                    .is_some_and(|(_, stop)| !stop.is_closed())
                {
                    return Err("Finish the current builder request first.".into());
                }
                data.app_builder = Some((id, stop));
                let hub = self.clone();
                viewer.builder = Some(Box::pin(async move {
                    tokio::select! {
                        biased;
                        _=stopped => Err("Builder request stopped.".into()),
                        answer=apps::suggest(&hub.app,role,prompt.to_string(),command) => {
                            Ok(serde_json::to_value(answer.map_err(|_| "Builder request failed. Your draft is unchanged.")?)?)
                        }
                    }
                }));
                return Ok(Value::Null);
            }
            Action::Stop { id } => {
                let mut data = self.data.lock().await;
                if !data
                    .app_builder
                    .as_ref()
                    .is_some_and(|(key, stop)| *key == id && !stop.is_closed())
                {
                    return Err("This builder request has ended.".into());
                }
                data.app_builder = None;
                return Ok(Value::Null);
            }
            Action::Save { target, definition } => {
                let definition = Definition::parse(&serde_json::to_vec(&definition)?)?;
                match target {
                    Some(t) => change(t, AppChange::SaveDraft(definition)),
                    None => AppOperation::CreateApp { definition },
                }
            }
            Action::Recover { target, checkpoint } => change(
                target,
                AppChange::RecoverDraft {
                    revision: checkpoint,
                },
            ),
            Action::Restore { target, version } => change(target, AppChange::Restore { version }),
            Action::Discard { target } => change(target, AppChange::DiscardDraft),
        };
        self.execute_app(write).await
    }
}

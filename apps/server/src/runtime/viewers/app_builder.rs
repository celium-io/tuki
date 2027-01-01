//! Only the local editor saves designs. A provider turn has no commit step.
use super::Viewer;
use crate::{
    app_definition::Definition,
    mcp::apps::{self, Role},
    runtime::{Arc, Hub, LabFeature, Result, agent_tools, apps::BuilderTurn, json},
    storage::{AppChange, AppDocument, AppOperation, AppResult},
};
use tuki_protocol::{
    AppBuilderAction as Action, AppEditor, AppHistory, AppReply, AppRevision, BuilderReply,
    WorkspaceReply,
};

// Viewer dispatch normally parses through Value. Inspect the original design too:
// reserializing it would discard duplicate keys and accept positional structs.
pub(super) fn valid_definition(frame: &str) -> bool {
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
    ) -> Result<WorkspaceReply> {
        let (write, receipt): (_, fn(tuki_protocol::AppReceipt) -> BuilderReply) = match action {
            Action::Open { target } => {
                let (current, draft) = match target {
                    Some(target) => {
                        let source = self.editor_source(&target).await?;
                        (source.current, source.draft)
                    }
                    None => (None, None),
                };
                return Ok(AppReply::Builder(BuilderReply::Open(AppEditor {
                    draft: draft.map(Definition::into_design),
                    current: current.map(Definition::into_design),
                    agents: apps::agents(
                        apps::AgentUse::Apps,
                        &self.app,
                        &self.data.lock().await.agents,
                    ),
                }))
                .into());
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
                return Ok(AppReply::Builder(BuilderReply::History(AppHistory {
                    drafts: serde_json::from_value(drafts)?,
                    versions: serde_json::from_value(versions)?,
                }))
                .into());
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
                return Ok(AppReply::Builder(BuilderReply::PreviewVersion(
                    current.restore(&earlier)?.into_design(),
                ))
                .into());
            }
            Action::Suggest {
                agent,
                model,
                target,
                definition,
                focus,
                id,
                text,
                history,
            } => {
                if uuid::Uuid::parse_str(&id).is_err()
                    || text.trim().is_empty()
                    || text.len() > 12000
                    || history.len() > 10
                {
                    return Err("Check the builder message.".into());
                }
                let mut prompt = json!({"message":text, "history":history,
                    "instructions":"Read the current working design first. Ask a short clarifying question without proposing changes if needed. Preview complete intermediate designs as you work. Propose the final design once."});
                let source = match &target {
                    Some(target) => Some(self.editor_source(target).await?),
                    None => None,
                };
                let working = match definition {
                    Some(d) => Some(Definition::parse(&serde_json::to_vec(&d)?)?),
                    None => None,
                };
                if let (Some(saved), Some(next)) =
                    (source.as_ref().and_then(|s| s.current.as_ref()), &working)
                {
                    saved.check_successor(next)?;
                }
                let design = working.or_else(|| source.and_then(|s| s.draft.or(s.current)));
                let original = json!(design);
                let mut safe = original.clone();
                agent_tools::secrets::redact(&mut safe);
                if original != safe {
                    return Err("Remove credentials from the design.".into());
                }
                let mut scope = None;
                if let Some(focus) = focus {
                    let design = design.as_ref().ok_or("Missing design.")?;
                    let view = design.view(&focus.view)?;
                    let hidden = focus
                        .screen
                        .and_then(|s| view.screen(s))
                        .and_then(|s| s.hidden.as_ref());
                    if focus.field.as_ref().is_some_and(|field| {
                        !view.visible(field) || hidden.is_some_and(|ids| ids.contains(field))
                    }) || (focus.field.is_none() && focus.screen.is_none())
                    {
                        return Err("Select a visible field.".into());
                    }
                    prompt["focus"] = json!(focus);
                    if let Some(screen) = focus.screen {
                        scope = Some((design.clone(), focus.view, screen));
                    }
                }
                let role = match target {
                    None => Role::NewApp,
                    Some(t) => Role::Builder {
                        id: t.app,
                        revision: t.revision,
                    },
                };
                let mut filtered = prompt.clone();
                agent_tools::secrets::redact(&mut filtered);
                if prompt != filtered || prompt.to_string().len() > 32_000 {
                    return Err("Shorten the message and remove credentials.".into());
                }
                let (stop, stopped) = tokio::sync::oneshot::channel();
                let mut data = self.data.lock().await;
                data.require_lab(LabFeature::Apps)?;
                let selection = apps::Selection::resolve(
                    apps::AgentUse::Apps,
                    &self.app,
                    &data.agents,
                    &agent,
                    &model,
                )?;
                if data
                    .app_builder
                    .as_ref()
                    .is_some_and(|turn| !turn.stop.is_closed())
                {
                    return Err("Finish the current builder request first.".into());
                }
                let (preview, receiver) = tokio::sync::watch::channel(None);
                viewer.preview = Some(receiver);
                let editor = apps::Editor {
                    id: id.clone(),
                    definition: design,
                    screen: scope.as_ref().map(|(_, view, size)| (view.clone(), *size)),
                    preview,
                };
                data.app_builder = Some(BuilderTurn { id, agent, stop });
                let hub = self.clone();
                viewer.builder = Some(Box::pin(async move {
                    tokio::select! {
                        biased;
                        _=stopped => Err("Builder request stopped.".into()),
                        answer=apps::suggest(&hub.app,role,prompt.to_string(),selection,editor) => {
                            let suggestion = answer.map_err(|_| "Builder request failed. Your draft is unchanged.")?;
                            if let (Some((original, id, screen)), Some(proposed)) = (scope, &suggestion.definition)
                                && !original.matches_screen_edit(proposed, &id, screen) {
                                return Err("The suggestion changed more than the selected layout. Your draft is unchanged.".into());
                            }
                            Ok(AppReply::Builder(BuilderReply::Suggest(suggestion)).into())
                        }
                    }
                }));
                return Ok(WorkspaceReply::Empty);
            }
            Action::Stop { id } => {
                let mut data = self.data.lock().await;
                if !data
                    .app_builder
                    .as_ref()
                    .is_some_and(|turn| turn.id == id && !turn.stop.is_closed())
                {
                    return Err("This builder request has ended.".into());
                }
                data.app_builder = None;
                return Ok(AppReply::Builder(BuilderReply::Stop(())).into());
            }
            Action::Save { target, definition } => {
                let definition = Definition::parse(&serde_json::to_vec(&definition)?)?;
                (
                    match target {
                        Some(t) => change(t, AppChange::SaveDraft(definition)),
                        None => AppOperation::CreateApp { definition },
                    },
                    BuilderReply::Save,
                )
            }
            Action::Recover { target, checkpoint } => (
                change(
                    target,
                    AppChange::RecoverDraft {
                        revision: checkpoint,
                    },
                ),
                BuilderReply::Recover,
            ),
            Action::Restore { target, version } => (
                change(target, AppChange::Restore { version }),
                BuilderReply::Restore,
            ),
            Action::Discard { target } => (
                change(target, AppChange::DiscardDraft),
                BuilderReply::Discard,
            ),
        };
        self.execute_app(write, |saved| AppReply::Builder(receipt(saved)))
            .await
            .map(Into::into)
    }
}

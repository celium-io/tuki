use crate::runtime::workspace::turns;
use tuki_protocol::FailureKind;

use super::{
    Arc, ClientMessage, Delivery, Hub, Input, PathBuf, REOPEN_FOLDERS, Receipt, Result,
    ServerMessage, Submission, Thread, ThreadStatus, WsParams, agent_tools, dispatch, json, mpsc,
    next_event, next_tool_event, now, prepare, startup,
};
impl Thread {
    pub(in crate::runtime) fn disconnect_idle(&mut self) -> Result<()> {
        if self.busy() {
            return Err("Stop this turn first.".into());
        }
        self.disconnect();
        Ok(())
    }
    pub(in crate::runtime) fn set_browser_access(&mut self, enabled: bool) -> Result<()> {
        if self.chat.fields["browserAccess"] == enabled {
            return Ok(());
        }
        if self.live.is_some() {
            self.send(ClientMessage::BrowserAccess { enabled })?;
        }
        self.idle_since = None;
        self.chat.fields["browserAccess"] = json!(enabled);
        if !enabled {
            self.clear_site_request();
        }
        Ok(())
    }
    pub(in crate::runtime) fn rewind(&mut self, cursor_id: String) -> Result<()> {
        self.require_free_queue()?;
        if self.applying_model() {
            return Err("Wait for the queued model change to finish.".into());
        }
        if self.recovering_prompt() || self.outbox.pending.is_some() {
            return Err("Resolve the previous prompt before rewinding.".into());
        }
        if self.chat.status != ThreadStatus::Ready
            || !self
                .checkpoint(&cursor_id)
                .is_some_and(|(c, _)| c["rewind"] == true)
        {
            return Err("This checkpoint is unavailable.".into());
        }
        self.send(ClientMessage::Rewind { cursor_id })?;
        self.wake_epoch += 1;
        self.chat.status = ThreadStatus::Rewinding;
        Ok(())
    }

    pub fn connect(&mut self, hub: &Arc<Hub>) -> Result<()> {
        if self.meta.fields["worktreeProposal"].is_object()
            || self.meta.fields["newWorktree"] == true
        {
            return Err("Choose a Git worktree before starting this draft.".into());
        }
        if self.live.is_some() {
            return self.drain();
        }
        let id = self.id();
        let params = WsParams {
            workspace: Some(PathBuf::from(self.meta.workspace.clone())),
            provider: Some(self.meta.provider.clone()),
            session_id: self.meta.fields["sessionId"].as_str().map(str::to_owned),
            browser_access: self.chat.fields["browserAccess"] == true,
            token: None,
        };
        let restored = self.resume_settings();
        let first = if self.meta.fields["setup"].is_object() {
            let mut s = self.meta.fields["setup"].clone();
            s["type"] = json!("startConfigured");
            let pending = &self.meta.fields["pendingSession"];
            s["operation"] = pending["type"].clone();
            s["sourceId"] = pending["sessionId"].clone();
            s["cursorId"] = pending["cursorId"].clone();
            s
        } else if self.meta.fields["pendingSession"].is_object() {
            self.meta.fields["pendingSession"].clone()
        } else {
            json!({"type":"start"})
        };
        let first = serde_json::from_value(first)?;
        let (tx, mut rx) = mpsc::channel(64);
        self.generation += 1;
        let generation = self.generation;
        // Prepared drafts confirm the default through the same path as the model picker.
        if let Some(model) = self.initial_model() {
            self.requested_model = Some(model);
            self.chat.selected_model = true;
        }
        self.live = Some(tx);
        self.chat.status = ThreadStatus::Starting;
        self.chat.fields["startingAt"] = json!(now());
        self.send(first)?;
        if self.fresh_agent() {
            self.begin_preparing(hub);
        }
        let weak = Arc::downgrade(hub);
        let provider = self.meta.provider.clone();
        // After a lost receipt the run is already interrupted. A later manual
        // prompt in the same thread can also have a ticket, so check its entry.
        let scheduled = self.meta.fields["scheduleStatus"] == "running"
            || (self.meta.fields["scheduleId"].is_string()
                && self
                    .pending_user()
                    .is_some_and(|e| e.fields["automated"] == true));
        let handed_off = self.handoff_position().is_some();
        let started = std::time::Instant::now();
        let app = hub.app.clone();
        let mut shutdown = hub.app.shutdown.clone();
        let checkpoints = self.checkpoints.clone();
        self.processes = crate::host::Processes::managed(hub.app.jobs.clone(), Some(id.clone()));
        let processes = self.processes.clone();
        tokio::spawn(async move {
            let prepared = prepare(&app, params).await;
            let failure = prepared.as_ref().err().copied();
            let Ok((Some(mut launch), access, mut tools)) = prepared else {
                let message = match failure {
                    Some(
                        status @ (axum::http::StatusCode::GONE
                        | axum::http::StatusCode::CONFLICT
                        | axum::http::StatusCode::FAILED_DEPENDENCY),
                    ) => crate::unavailable(status),
                    _ => "Enable this agent in Settings > Agent Providers first.",
                };
                let error = ServerMessage::failure(FailureKind::Setup, message);
                if let Some(hub) = weak.upgrade()
                    && hub.receive(&id, generation, error).await.is_err()
                {
                    tracing::error!("could not record startup failure");
                }
                return;
            };
            {
                let Some(hub) = weak.upgrade() else { return };
                let Ok((rules, guide)) = hub.project_instructions(&id, generation).await else {
                    let error = ServerMessage::failure(
                        FailureKind::Other,
                        "Could not read project instructions. Review the Project section in Contexts.",
                    );
                    if hub.receive(&id, generation, error).await.is_err() {
                        tracing::error!("could not record project instructions failure");
                    }
                    return;
                };
                launch.project_instructions = rules;
                launch.idle_settings = restored;
                launch.checkpoints = checkpoints;
                launch.processes = processes;
                launch.context_guide = guide;
                let Ok(servers) = hub.managed_servers(&id, generation).await else {
                    let error = ServerMessage::failure(
                        FailureKind::SessionSetup,
                        "Check Settings → MCP servers and unlock your system credential store.",
                    );
                    let _ = hub.receive(&id, generation, error).await;
                    return;
                };
                launch.managed_mcp = servers;
                use crate::agent::Suggestions;
                launch.suggestions = if !hub.data.lock().await.agent_suggestions() {
                    Suggestions::Off
                } else if scheduled {
                    Suggestions::AfterSchedule
                } else {
                    Suggestions::On
                };
            }
            let mut private_setup =
                launch.project_instructions.is_some() || launch.context_guide.is_some();
            if rx.is_closed() {
                return;
            }
            if let Some(access) = &access {
                access.bind(agent_tools::Session::new(
                    weak.clone(),
                    id.clone(),
                    generation,
                    handed_off,
                ));
            }
            let (receipts, mut delivery) = mpsc::channel::<Delivery>(1);
            let root = launch.cwd.clone();
            let mut config = Some(launch);
            let mut session = None;
            let mut prompted = None;
            let mut capture = None;
            loop {
                let event = tokio::select! {
                    _ = async { let _ = shutdown.wait_for(|stop| *stop).await; } => break,
                    event = next_event(&mut session) => event,
                    Some(event) = next_tool_event(&mut tools) => Some(event),
                    Some((receipt, saved)) = delivery.recv() => {
                        let Some(hub) = weak.upgrade() else { break };
                        if let Err(e) = hub.record_prompt(&id, generation, receipt).await {
                            tracing::error!(%e, "could not record prompt receipt");
                            Some(ServerMessage::error(e.to_string()))
                        } else {
                            let _ = saved.send(());
                            continue;
                        }
                    }
                    cmd = rx.recv() => {
                        let event = match cmd {
                            None => break,
                            Some(Input::StopWork(run)) => {
                                let Some(hub) = weak.upgrade() else { break };
                                let data = hub.data.lock().await;
                                let Some(thread) = data.threads.get(&id).filter(|t| t.generation == generation) else { break };
                                let Ok(target) = thread.stop_target(&run) else {continue};
                                dispatch(target, &mut config, &mut session, access.as_ref())
                            }
                            Some(Input::Deny { message, turn, note, reply }) => {
                                let Some(hub) = weak.upgrade() else {break};
                                let result = dispatch(message, &mut config, &mut session, access.as_ref());
                                if matches!(result, None | Some(ServerMessage::PlanDeclined { .. })) {
                                    hub.denied(&id,generation,turn,note,reply).await;
                                } else {
                                    let _ = reply.send(Err("This request ended before the note could be sent."));
                                }
                                result
                            }
                            Some(Input::Control(cmd)) => {
                                // A restored profile may name a project that is no longer open.
                                // Check the actual startup payload after asynchronous preparation.
                                let allowed = if let ClientMessage::StartConfigured { directories, .. } = &cmd {
                                    let Some(hub) = weak.upgrade() else { break };
                                    let data = hub.data.lock().await;
                                    let Some(thread) = data.threads.get(&id).filter(|t| t.generation == generation) else { break };
                                    data.check_directories(&thread.meta.workspace, directories).is_ok()
                                } else {
                                    true
                                };
                                if allowed {
                                    let setting = match &cmd {
                                        ClientMessage::SetConfig { config_id, .. } => Some(config_id.clone()),
                                        _ => None,
                                    };
                                    let reply = dispatch(cmd, &mut config, &mut session, access.as_ref());
                                    // A local refusal never reaches the adapter. Only this
                                    // command's immediate notice can release its guard.
                                    match (setting.as_deref(), reply) {
                                        // Keep automatic turns waiting for a confirmed model
                                        // even when the local command queue refused the switch.
                                        (Some("model"), Some(ServerMessage::Notice { .. })) => Some(ServerMessage::ModelRejected),
                                        (Some(key), notice @ Some(ServerMessage::Notice { .. })) => {
                                            let Some(hub) = weak.upgrade() else { break };
                                            let mut data = hub.data.lock().await;
                                            let Some(thread) = data.threads.get_mut(&id).filter(|t| t.generation == generation) else { break };
                                            if thread.applying_model() { thread.pause_model_change(); }
                                            thread.chat.pending_settings = thread.chat.pending_settings.saturating_sub(1);
                                            if key == "mode" { thread.chat.pending_mode = None; }
                                            if thread.chat.initial_change.take().is_some() {
                                                thread.require_default_review("The agent refused a saved setting. Review it before sending.");
                                            }
                                            notice
                                        }
                                        (_, reply) => reply,
                                    }
                                } else {
                                    Some(ServerMessage::failure(FailureKind::Setup, REOPEN_FOLDERS))
                                }
                            }
                            Some(Input::Prompt { mut prompt, history, position, retry }) => {
                                let Some(agent) = session.as_mut() else { break };
                                // Retry an unconfirmed message in the session that may have it.
                                if retry.is_none() && let Some(hub) = weak.upgrade() {
                                    let data = hub.data.lock().await;
                                    if data.threads.get(&id).is_some_and(|t| !t.background_work()) {
                                        agent.suggest(data.agent_suggestions());
                                    }
                                }
                                // A queued prompt can outlive the folder even in a connected session.
                                let available = crate::project::available(&root).await;
                                let receipt = if available || retry.is_some() {
                                    Receipt::NotSent
                                } else {
                                    Receipt::UnavailableFolder(position)
                                };
                                // Capture at dispatch, never on enqueue, history replay or steering.
                                // A retry with uncertain delivery has no trustworthy before image.
                                let _starting = turns::START.read().await;
                                if available && retry.is_none() {
                                    let Some(hub) = weak.upgrade() else { break };
                                    capture = turns::begin(&hub, &id, &root).await;
                                    if rx.is_closed() { break; }
                                }
                                let reply = if available {
                                    let submission = Submission { thread:id.clone(), position, retry, receipts: receipts.clone() };
                                    match crate::runtime::attachments::resolve(&id, &mut prompt.images).await {
                                        Ok(()) => agent.prompt(prompt, history, Some(submission)),
                                        Err(_) => Some(ServerMessage::error("An attached file is missing. Attach it again.")),
                                    }
                                } else {
                                    Some(ServerMessage::error(crate::project::UNAVAILABLE))
                                };
                                if reply.is_some() {
                                    capture = None;
                                    let Some(hub) = weak.upgrade() else { break };
                                    if hub.record_prompt(&id, generation, receipt).await.is_err() {
                                        tracing::error!("could not record unsent prompt");
                                    }
                                } else {
                                    prompted = Some(std::time::Instant::now());
                                }
                                reply
                            }
                        };
                        let Some(event) = event else { continue };
                        Some(event)
                    }
                };
                let Some(hub) = weak.upgrade() else { break };
                let closed = event.is_none();
                let mut event = event.unwrap_or(ServerMessage::failure(
                    FailureKind::Stopped,
                    "The agent stopped unexpectedly.",
                ));
                // An adapter can echo the rejected session request in its error.
                if private_setup
                    && let ServerMessage::Error {
                        message,
                        kind: FailureKind::Other,
                        ..
                    } = &mut event
                    && message != REOPEN_FOLDERS
                    && message != crate::project::UNAVAILABLE
                {
                    *message = if message.ends_with(crate::agent::NO_INSTRUCTIONS) {
                        crate::agent::NO_INSTRUCTIONS.into()
                    } else {
                        "Agent could not start. Check project instructions, agent access and Session setup.".into()
                    };
                }
                if matches!(event, ServerMessage::Session { .. }) {
                    private_setup = false;
                    tracing::debug!(%provider, %id, elapsed_ms = started.elapsed().as_millis(), "agent session ready");
                }
                if prompted.is_some()
                    && startup::reply_text(&event)
                    && let Some(sent) = prompted.take()
                {
                    tracing::debug!(%provider, %id, elapsed_ms = sent.elapsed().as_millis(), "first reply text after prompt");
                }
                // Finish before receive can dispatch the next queued prompt.
                if matches!(
                    event,
                    ServerMessage::TurnEnded { .. }
                        | ServerMessage::Error { .. }
                        | ServerMessage::QuotaExceeded { .. }
                ) && let Some(before) = capture.take()
                {
                    let summary = before.finish(&id).await.ok();
                    let mut data = hub.data.lock().await;
                    let Some(thread) = data
                        .threads
                        .get_mut(&id)
                        .filter(|t| t.generation == generation)
                    else {
                        break;
                    };
                    thread.turn_changes = summary;
                }
                if hub.receive(&id, generation, event).await.is_err() {
                    tracing::error!("could not record agent event");
                    // No more events will arrive from this adapter. Leave all
                    // queued work paused and retain the partial answer for the
                    // next successful save, including edits to an existing row.
                    let mut data = hub.data.lock().await;
                    if let Some(thread) = data.threads.get(&id)
                        && thread.generation == generation
                    {
                        data.interrupt_session_changes(&id);
                        if let Some(thread) = data.threads.get_mut(&id) {
                            thread.disconnect();
                            thread.report_failed_save();
                        }
                    }
                    hub.notify();
                    break;
                }
                if closed {
                    break;
                }
            }
            drop(access);
            if let Some(agent) = session {
                agent.close().await;
            }
        });
        Ok(())
    }
}

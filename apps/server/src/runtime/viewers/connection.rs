//! Authenticate one viewer, route requests and publish changes.
use crate::runtime::{
    Arc, CloseFrame, Duration, HeaderMap, Hub, IntoResponse, Message, PHONE_PROTOCOL_VERSION, Path,
    Response, StartupThread, State, StatusCode, Value, Viewer, ViewerHandshake, ViewerRole,
    WebSocket, WebSocketUpgrade, WorkspaceUpdate, available, json, mpsc, phones,
};
use tuki_protocol::{
    GitAction, GitOperation, RepositoryAction, WorkspaceCommand as Cmd, WorkspaceReply,
};

struct Comparison {
    id: Value,
    thread: String,
    reviewing: bool,
    task: tokio::task::JoinHandle<crate::runtime::Result<WorkspaceReply>>,
}

impl Comparison {
    fn start(id: Value, thread: String, reviewing: bool, read: super::PendingReply) -> Self {
        // A Git suggestion can queue for the same lock as a viewer refresh.
        // Polling it only in select! would strand the first waiter during refresh.
        Self {
            id,
            thread,
            reviewing,
            task: tokio::spawn(read),
        }
    }
}

impl Drop for Comparison {
    fn drop(&mut self) {
        // Dropping a bare JoinHandle would leave the CLI running.
        self.task.abort();
    }
}

struct GitJob {
    request: Value,
    key: Option<String>,
    cancelled: &'static str,
}

impl GitJob {
    // Older clients omit the cancellation key. They still need a responsive socket.
    fn for_command(command: &Cmd, request: &mut Value) -> Option<Self> {
        use GitOperation::*;
        let (key, cancelled) = match command {
            Cmd::PrepareDraftWorktree { .. } => (&None, "Check worktree setup before retrying."),
            Cmd::Repository {
                action: RepositoryAction::Clone { job, .. },
                ..
            } => (
                job,
                "Clone cancelled. Check the destination folder for partial files before retrying.",
            ),
            Cmd::Repository {
                action:
                    RepositoryAction::Update {
                        operation: Pull { job, .. } | Fetch { job, .. },
                        ..
                    },
                ..
            } => (
                job,
                "Git cancelled. Remote branches may have updated. Check the checkout before retrying.",
            ),
            Cmd::Publish { job, .. }
            | Cmd::Git {
                action: GitAction::Commit { job, .. },
                ..
            }
            | Cmd::Repository {
                action:
                    RepositoryAction::Update {
                        operation: Push { job, .. } | Merge { job, .. } | CompleteMerge { job, .. },
                        ..
                    },
                ..
            } if job.is_some() => (job, "Git cancelled. Check the repository before retrying."),
            _ => return None,
        };
        Some(Self {
            request: request.take(),
            key: key.clone(),
            cancelled,
        })
    }
}

fn command_reply(id: Value, result: crate::runtime::Result<WorkspaceReply>) -> Value {
    match result {
        Ok(value) => json!({"id": id, "value": value}),
        Err(error) => json!(tuki_protocol::WorkspaceFailure {
            id,
            error: error.to_string(),
            code: error.downcast_ref().copied(),
        }),
    }
}

pub(in crate::runtime) async fn visual(
    State(h): State<Arc<Hub>>,
    Path(id): Path<String>,
) -> Response {
    let Some(html) = h.visuals.lock().await.get(&id).cloned() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    ([("content-type","text/html; charset=utf-8"),("cache-control","no-store"),("content-security-policy","sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")],html).into_response()
}
pub(in crate::runtime) async fn upgrade(
    State(h): State<Arc<Hub>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if headers.get("origin").and_then(|v| v.to_str().ok()) != Some(&h.origin)
        && !crate::trusted_origin(&h.app, &headers)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(64 * 1024 * 1024)
        .on_upgrade(move |socket| viewer(socket, h, None))
}
pub(in crate::runtime) async fn send(ws: &mut WebSocket, value: impl serde::Serialize) -> bool {
    let Ok(text) = serde_json::to_string(&value) else {
        return false;
    };
    matches!(
        tokio::time::timeout(Duration::from_secs(10), ws.send(Message::Text(text.into()))).await,
        Ok(Ok(()))
    )
}
pub(in crate::runtime) async fn close(ws: &mut WebSocket, code: u16, reason: &'static str) {
    let _ = ws
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        })))
        .await;
}
pub(in crate::runtime) async fn viewer(
    mut ws: WebSocket,
    h: Arc<Hub>,
    remote: Option<phones::Client>,
) {
    let Ok(Some(Ok(Message::Text(text)))) =
        tokio::time::timeout(Duration::from_secs(5), ws.recv()).await
    else {
        return;
    };
    if text.len() > 8192 {
        return;
    }
    let Ok(auth) = serde_json::from_str::<Value>(&text) else {
        return;
    };
    if remote.is_some() && auth["version"] != PHONE_PROTOCOL_VERSION {
        close(&mut ws, 4406, "Incompatible Tuki version").await;
        return;
    }
    let Ok(auth) = serde_json::from_value::<ViewerHandshake>(auth) else {
        close(&mut ws, 4401, "Unauthorized").await;
        return;
    };
    let (role, selection) = if let Some(client) = remote {
        let Ok(phones) = h.browser_registry().await else {
            return;
        };
        match phones.authenticate(client, auth).await {
            Ok(phones::Login::Paired(token)) => {
                send(&mut ws, json!({"paired":token})).await;
                close(&mut ws, 1000, "Paired").await;
                return;
            }
            Ok(phones::Login::Device(grant, selection)) => (ViewerRole::Phone(grant), *selection),
            Err(_) => {
                close(&mut ws, 4401, "Unauthorized").await;
                return;
            }
        }
    } else {
        let ViewerHandshake::Local { token, selection } = auth else {
            close(&mut ws, 4401, "Unauthorized").await;
            return;
        };
        let role = if h.app.token.as_ref() == Some(&token) {
            ViewerRole::Owner
        } else if token == h.token {
            ViewerRole::Local
        } else {
            close(&mut ws, 4401, "Unauthorized").await;
            return;
        };
        (role, selection)
    };
    drop(text);
    let mut selection = selection;
    if let Some(target) = selection.target.take() {
        return super::hosts::relay(ws, h, role, target, selection).await;
    }
    session(ws, h, role, selection).await;
}

/// A slow board owner must not collect unlimited drawings from one viewer.
const BOARDS: usize = 8;

/// Local, paired and linked viewers share selection, authorization and delivery.
pub(super) async fn session(
    mut ws: WebSocket,
    h: Arc<Hub>,
    role: ViewerRole,
    selection: tuki_protocol::ViewerSelection,
) {
    let (output, mut frames) = mpsc::channel(32);
    let mut selected = selection.selected.unwrap_or_default();
    if matches!(role, ViewerRole::Owner) {
        let initial = {
            let mut data = h.data.lock().await;
            // Reclaim a live composer or a first edit saved just before disconnect.
            // After a restart or expiry, return to the last saved conversation.
            if !data.threads.contains_key(&selected)
                && let Some(saved) = selection.last_saved
                && data
                    .threads
                    .get(&saved)
                    .is_some_and(|t| t.composer.is_none())
            {
                selected = saved;
            }
            data.startup_thread.take().map(|startup| {
                let workspace = data
                    .visible_threads()
                    .find(|t| t.meta.id == selected)
                    .map(|t| t.meta.workspace.clone())
                    .unwrap_or_default();
                (startup, workspace)
            })
        };
        if let Some((startup, workspace)) = initial {
            match startup {
                StartupThread::Open(id) => {
                    // The override chooses a folder. Keep the viewer's chat within it.
                    if workspace != h.app.workspace.to_string_lossy() {
                        selected = id;
                    }
                }
                StartupThread::Fallback(id) => {
                    if !available(&workspace).await {
                        selected = id;
                    }
                }
            }
            let mut data = h.data.lock().await;
            if let Some(t) = data.threads.get(&selected)
                && h.available_provider(&data, &t.meta.provider)
                && t.can_prepare_at_launch()
                && let Some(t) = data.threads.get_mut(&selected)
            {
                // Only the first desktop window consumes startup_thread.
                if let Err(error) = t.connect(&h) {
                    t.notice(&error.to_string());
                }
                h.notify();
            }
        }
    }
    let mut viewer = Viewer::new(role, output, selected, selection.watching);
    if viewer.watching[0].is_some() && selection.also_watching != viewer.watching[0] {
        viewer.watching[1] = selection.also_watching;
    }
    let mut revoked = viewer.role.phone().cloned();
    let mut updates = h.changed.subscribe();
    let mut shutdown = h.app.shutdown.clone();
    let mut refresh = true;
    let mut reply_after_view: Option<Value> = None;
    let mut steering_id = None;
    // Dropping the set on disconnect aborts the child and its Git process group.
    let mut git_tasks = tokio::task::JoinSet::<crate::runtime::Result<WorkspaceReply>>::new();
    let mut git_job: Option<GitJob> = None;
    let mut remote_id = None;
    let mut comparison: Option<Comparison> = None;
    let mut builder: Option<(Value, super::PendingReply)> = None;
    let mut source: Option<(Value, super::PendingReply)> = None;
    let mut boards = tokio::task::JoinSet::new();
    // Only monitor this viewer's open folder. A disconnected drive must not
    // block the socket or build up filesystem requests.
    let mut folder_check: Option<tokio::task::JoinHandle<()>> = None;
    let mut check_folder = tokio::time::interval(Duration::from_secs(5));
    'session: while !*shutdown.borrow() {
        if let Some(grant) = viewer.role.phone().filter(|grant| grant.invalid()) {
            close(&mut ws, 4401, grant.end_reason()).await;
            break;
        }
        if refresh {
            updates.borrow_and_update();
            for (id, pending) in &mut viewer.pending_actions {
                if !pending.announced {
                    pending.announced = true;
                    let packet = crate::runtime::terminal::Frame {
                        terminal: id.clone(),
                        generation: String::new(),
                        event: tuki_protocol::TerminalEvent::Queued {
                            queued: true,
                            job_id: Some(pending.ticket.id().to_owned()),
                        },
                    };
                    if !send(&mut ws, packet).await {
                        break 'session;
                    }
                }
            }
            // Complete checkout validation before handling another command on this
            // socket. A suspended validation can hold the very lock that command needs.
            // Revalidation may need the checkout lock. Resume after the job releases it.
            while git_job.is_none()
                && let Some(id) = viewer
                    .pending_actions
                    .iter_mut()
                    .find_map(|(id, pending)| pending.ticket.admitted().then(|| id.clone()))
            {
                let pending = viewer.pending_actions.remove(&id).expect("pending action");
                let size = pending.size;
                let thread = pending.thread.clone();
                let result = h.resume_action(&id, pending).await;
                let packet = viewer.finish_action(id, thread, size, result);
                if !send(&mut ws, packet).await {
                    break 'session;
                }
            }
            let view = h.view(&mut viewer).await;
            if viewer.role.phone().is_some_and(phones::Grant::invalid) {
                continue;
            }
            if !send(&mut ws, WorkspaceUpdate { view }).await {
                break;
            }
            if let Some(reply) = reply_after_view.take()
                && !send(&mut ws, reply).await
            {
                break;
            }
            refresh = false;
        }
        tokio::select! {
            _ = shutdown.changed() => break,
            _ = phones::revoked(&mut revoked) => {
                if let Some(grant) = viewer.role.phone() {
                    close(&mut ws, 4401, grant.end_reason()).await;
                }
                break;
            },
            _ = updates.changed() => refresh = true,
            _ = check_folder.tick() => {
                if folder_check.as_ref().is_none_or(|task| task.is_finished()) {
                    let hub = Arc::clone(&h);
                    let id = viewer.selected.clone();
                    folder_check = Some(tokio::spawn(async move {
                        let _ = hub.require_thread_folder(&id).await;
                    }));
                }
            }
            // Continue streaming updates and handling Stop while awaiting the
            // adapter. Never acknowledge a direction just for sending it.
            confirmation = async { viewer.steering.as_mut().expect("pending direction").await }, if steering_id.is_some() => {
                let id = steering_id.take();
                viewer.steering = None;
                if viewer.check_connected().is_err() { continue; }
                let reply = match confirmation {
                    Ok(Ok(())) => json!({"id":id,"value":null}),
                    Ok(Err(message)) => json!({"id":id,"error":message}),
                    Err(_) => json!({"id":id,"error":"Delivery could not be confirmed. Check the conversation before sending again."}),
                };
                reply_after_view = Some(reply);
                refresh = true;
            }
            // Keep the socket interactive during probes, fetch and checkout.
            result = async { viewer.remote.as_mut().expect("pending remote request").as_mut().await }, if remote_id.is_some() => {
                viewer.remote=None;
                let id=remote_id.take();
                if viewer.check_connected().is_err() { continue; }
                let reply=match result {
                    Ok(value)=>json!({"id":id,"value":value}),
                    Err(e)=>json!({"id":id,"error":e.to_string()}),
                };
                if !send(&mut ws,reply).await {break}
            }
            changed = async { viewer.preview.as_mut().expect("preview").changed().await }, if viewer.preview.is_some() => {
                if changed.is_err() {
                    viewer.preview = None;
                    continue;
                }
                let preview = viewer.preview.as_mut().and_then(|rx| rx.borrow_and_update().clone());
                let Some(preview) = preview else { continue };
                viewer.next_preview = Some(preview);
                refresh = true;
            }
            result = async { source.as_mut().expect("pending source").1.as_mut().await }, if source.is_some() => {
                let (id, _) = source.take().expect("pending source");
                if viewer.check_connected().is_err() { continue; }
                if !send(&mut ws, command_reply(id, result)).await { break }
            }
            result = async { builder.as_mut().expect("pending builder").1.as_mut().await }, if builder.is_some() => {
                viewer.preview = None;
                let (id, _) = builder.take().expect("pending builder");
                if viewer.check_connected().is_err() { continue; }
                if !send(&mut ws, command_reply(id, result)).await { break }
            }
            Some(answer) = boards.join_next() => {
                let Ok((id, result)): Result<(Value, crate::runtime::Result<WorkspaceReply>), _> = answer else { break };
                if viewer.check_connected().is_err() { continue; }
                if !send(&mut ws, command_reply(id, result)).await { break }
            }
            result = async { (&mut comparison.as_mut().expect("pending comparison").task).await }, if comparison.is_some() => {
                let pending = comparison.take().expect("pending comparison");
                if viewer.check_connected().is_err() { continue; }
                let id = &pending.id;
                let reply = match result {
                    _ if pending.thread != viewer.selected => json!({"id":id,"error":"Select this conversation first."}),
                    Ok(Ok(value)) => json!({"id":id,"value":value}),
                    Ok(Err(error)) => json!({"id":id,"error":error.to_string()}),
                    Err(_) => json!({"id":id,"error":"The comparison stopped unexpectedly."}),
                };
                if !send(&mut ws, reply).await { break }
            }
            Some(result) = git_tasks.join_next() => {
                let id = git_job.take().expect("pending Git action").request;
                refresh |= !viewer.pending_actions.is_empty();
                if viewer.check_connected().is_err() { continue; }
                let reply = match result {
                    Ok(result) => command_reply(id, result),
                    Err(_) => json!({"id":id,"error":"Git stopped. Check the repository before retrying."}),
                };
                if !send(&mut ws, reply).await { break }
            }
            Some(packet) = frames.recv() => {
                if viewer.check_connected().is_err() { continue; }
                let Some(terminal) = viewer.terminals.get(&packet.terminal) else {continue};
                if packet.generation != terminal.generation {continue;}
                if matches!(packet.event,tuki_protocol::TerminalEvent::Exit {..}) {
                    viewer.terminals.remove(&packet.terminal);
                }
                if !send(&mut ws, packet).await { break }
            },
            incoming = ws.recv() => {
                let text = match incoming {
                    Some(Ok(Message::Text(text))) => text,
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => break,
                };
                let Ok(mut req) = serde_json::from_str::<Value>(&text) else { break };
                let sensitive = matches!(req["command"]["type"].as_str(), Some("answerSecret" | "generateWorkflowKey" | "registerPush" | "webPush" | "hosts"))
                    || (req["command"]["type"] == "terminal" && req["command"]["command"]["type"] == "resume");
                let private_edit = req["command"]["type"] == "saveProjectContext";
                let private_review = req["command"]["type"] == "reviewDiff";
                let forget = req["command"]["type"] == "phones" && req["command"]["action"] == "forget";
                let command = serde_json::from_value(req["command"].take());
                if matches!(&command, Ok(Cmd::Apps { action: tuki_protocol::AppCommand::Builder {
                    action: tuki_protocol::AppBuilderAction::Save { .. } |
                        tuki_protocol::AppBuilderAction::Suggest { definition: Some(_), .. }
                }})) && !super::app_builder::valid_definition(&text) {
                    if !send(&mut ws, json!({"id":req["id"],"error":"Invalid app definition."})).await { break }
                    continue;
                }
                // A cancellable action belongs only to the requesting socket. Keep receiving
                // commands while Git runs, including revocation and a matching cancellation.
                let reviewing = matches!(&command,Ok(Cmd::ReviewDiff { .. }));
                match &command {
                    Ok(Cmd::CancelGit { job }) if git_job.as_ref().and_then(|pending| pending.key.as_ref()) == Some(job) => {
                        let pending = git_job.take().expect("pending Git action");
                        git_tasks.shutdown().await;
                        refresh |= !viewer.pending_actions.is_empty();
                        let cancelled = json!({"id":pending.request,"error":pending.cancelled});
                        if !send(&mut ws, cancelled).await || !send(&mut ws, json!({"id":req["id"],"value":null})).await {
                            break;
                        }
                        continue;
                    }
                    Ok(Cmd::Git { .. } | Cmd::Publish { .. } | Cmd::Repository { .. } | Cmd::PrepareDraftWorktree { .. }) if git_job.is_some() => {
                        let busy = json!({"id":req["id"],"error":crate::runtime::workspace::GitBusy.to_string()});
                        if !send(&mut ws, busy).await { break }
                        continue;
                    }
                    Ok(action) if let Some(pending) = GitJob::for_command(action, &mut req["id"]) => {
                        if pending.key.as_ref().is_some_and(|key| uuid::Uuid::parse_str(key).is_err()) {
                            if !send(&mut ws, json!({"id":pending.request,"error":"Invalid Git operation ID."})).await { break }
                            continue;
                        }
                        git_job = Some(pending);
                        let action = command.expect("parsed Git action");
                        let mut caller = Viewer::new(viewer.role.clone(), viewer.output.clone(), viewer.selected.clone(), None);
                        caller.connection = viewer.connection.clone();
                        let hub = h.clone();
                        // Other commands on this socket may also need the checkout lock.
                        // Drive Git independently so it can finish and release the lock.
                        git_tasks.spawn(async move {
                            hub.command(&mut caller, action).await
                        });
                        continue;
                    }
                    _ => {}
                }
                let editing_draft = matches!(command, Ok(Cmd::Thread {
                    action: tuki_protocol::ThreadAction::SetDraft { .. }
                        | tuki_protocol::ThreadAction::ReturnToParent { .. }, ..
                }));
                let publish_on_success = matches!(command, Ok(Cmd::OpenHomeDraft { .. } | Cmd::ThreadImpact { .. } | Cmd::DraftTask { .. } | Cmd::Thread {
                    action: tuki_protocol::ThreadAction::AppendBrowserFeedback { .. }
                        | tuki_protocol::ThreadAction::SelectMessage { .. }
                        | tuki_protocol::ThreadAction::AppendPlanComments { .. }
                        | tuki_protocol::ThreadAction::InsertDraftText { .. }
                        | tuki_protocol::ThreadAction::InsertTextFile { .. }
                        | tuki_protocol::ThreadAction::SelectModel { .. }
                        | tuki_protocol::ThreadAction::Submit { .. }
                        | tuki_protocol::ThreadAction::UseSuggestion { .. }
                        | tuki_protocol::ThreadAction::StashPrompt { .. }
                        | tuki_protocol::ThreadAction::RestoreStashedPrompt { .. }
                        | tuki_protocol::ThreadAction::AppendDiffComments { .. }, ..
                }));
                let result = match command {
                    Ok(command) => tokio::select! {
                        _ = shutdown.wait_for(|stop| *stop) => break,
                        result = crate::runtime::workspace::GIT_JOB_PENDING.scope(
                            git_job.is_some(), h.command(&mut viewer, command)
                        ) => result,
                    },
                    Err(_) if sensitive => Err("Invalid credential response.".into()),
                    Err(_) if viewer.role.phone().is_some() => Err("Invalid phone command.".into()),
                    Err(_) if private_edit => Err("Invalid project context edit.".into()),
                    Err(_) if private_review => Err("Invalid workspace command for a diff review.".into()),
                    Err(error) => Err(format!(
                        "Invalid workspace command. Update both clients and restart the server. {error}"
                    ).into()),
                };
                if !forget && viewer.role.phone().is_some_and(phones::Grant::invalid) {
                    continue;
                }
                if viewer.remote.is_some() && remote_id.is_none() && result.is_ok() {
                    remote_id=Some(req["id"].take());
                    continue;
                }
                if let Some(request) = viewer.source.take() {
                    if let Some((id, _)) = source.replace((req["id"].take(), request))
                        && !send(&mut ws,json!({"id":id,"error":"Source preview replaced."})).await { break }
                    continue;
                }
                if let Some(request) = viewer.builder.take() {
                    // Drop pending suggestions on disconnect, unlike committed board writes.
                    if let Some((id, _)) = builder.replace((req["id"].take(), request))
                        && !send(&mut ws,json!({"id":id,"error":"Builder request stopped."})).await { break }
                    continue;
                }
                if let Some(request) = viewer.board.take() {
                    if boards.len() < BOARDS {
                        let id = req["id"].take();
                        boards.spawn(async move { (id, request.await) });
                    } else if !send(&mut ws, json!({"id":req["id"],"error":"Wait for the whiteboard to answer, then try again."})).await { break }
                    continue;
                }
                if let Some(read) = viewer.comparison.take() {
                    if comparison.as_ref().is_some_and(|pending| reviewing || pending.reviewing) {
                        if !send(&mut ws, json!({"id":req["id"],"error":"Wait for the current comparison or review to finish."})).await { break }
                        continue;
                    }
                    if let Some(old) = comparison.take() {
                        let reply = json!({"id":old.id,"error":"Comparison replaced."});
                        drop(old);
                        if !send(&mut ws, reply).await { break }
                    }
                    comparison = Some(Comparison::start(req["id"].take(), viewer.selected.clone(), reviewing, read));
                    continue;
                }
                if viewer.steering.is_some() && steering_id.is_none() && result.is_ok() {
                    steering_id = Some(req["id"].take());
                    continue;
                }
                // Publish the child before selection, and the model or draft
                // before the viewer resumes editing or unlocks Send.
                let wait_for_view = editing_draft || (publish_on_success && result.is_ok());
                let reply = command_reply(req["id"].take(), result);
                if wait_for_view {
                    reply_after_view = Some(reply);
                    refresh = true;
                    continue;
                }
                if !send(&mut ws, reply).await { break }
            }
        }
    }
    drop(comparison);
    drop(git_tasks);
    if let Some(task) = folder_check {
        task.abort();
    }
    drop(frames);
    viewer.detach_shells(&h);
    // Closing a window must not cancel a save that is on its way.
    boards.detach_all();
    viewer.pending_actions.clear();
    viewer.dictation_drafts.clear();
    if !viewer.held_composers.is_empty() {
        viewer.release_idle_composers(&mut *h.data.lock().await);
    }
    // Leave time for the first draft replacement to arrive after a reconnect.
    let id = viewer.selected;
    let owner = Arc::downgrade(&viewer.connection);
    if h.data
        .lock()
        .await
        .threads
        .get(&id)
        .is_some_and(|t| t.composer.is_some())
    {
        let hub = Arc::downgrade(&h);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(180)).await;
            let Some(hub) = hub.upgrade() else { return };
            let mut d = hub.data.lock().await;
            if d.threads
                .get(&id)
                .and_then(|t| t.composer.as_ref())
                .is_some_and(|c| c.owned_by(&owner))
            {
                d.discard_composer(&id);
            }
        });
    }
    if let Some(pending) = viewer.account.take() {
        pending.session.close().await;
    }
    let mut visuals = h.visuals.lock().await;
    for id in viewer.visuals {
        visuals.remove(&id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::{Mutex, oneshot};
    use tokio::time::timeout;

    #[tokio::test]
    async fn comparison_releases_the_lock_before_the_viewer_reads_its_reply() {
        let data = Arc::new(Mutex::new(false));
        let editing = data.lock().await;
        let (queued, waiting) = oneshot::channel();
        let shared = data.clone();
        let read = Box::pin(async move {
            let mut lock = std::pin::pin!(shared.lock());
            assert!(futures_util::poll!(&mut lock).is_pending());
            queued.send(()).unwrap();
            *lock.await = true;
            Ok(WorkspaceReply::Empty)
        });
        let mut comparison = Comparison::start(json!(1), "topic".into(), false, read);
        timeout(Duration::from_secs(5), waiting)
            .await
            .unwrap()
            .unwrap();
        // Queue the refresh second, then release the other viewer's edit.
        let mut refresh = std::pin::pin!(data.lock());
        assert!(futures_util::poll!(&mut refresh).is_pending());
        drop(editing);
        assert!(*timeout(Duration::from_secs(5), refresh).await.unwrap());
        (&mut comparison.task).await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn dropping_a_comparison_cancels_the_pending_read() {
        let (mut release, held) = oneshot::channel::<()>();
        let read = Box::pin(async move {
            held.await.unwrap();
            Ok(WorkspaceReply::Empty)
        });
        let comparison = Comparison::start(json!(1), "topic".into(), false, read);
        drop(comparison);
        timeout(Duration::from_secs(5), release.closed())
            .await
            .unwrap();
    }
}

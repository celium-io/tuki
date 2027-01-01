//! The desktop-facing half of a session. Cancellation and permission replies
//! never queue behind the ACP prompt they control.

use std::time::Duration;

use agent_client_protocol::v1::schema as acp;
use base64::prelude::{BASE64_STANDARD, Engine as _};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tuki_protocol::{ClientMessage, ConfigOption, PromptImage, ServerMessage};

use crate::agent::{self, Command, Event, Launch};
use crate::updates::{self, Updates};

pub(crate) const PREVIEW_INTERVAL: Duration = Duration::from_millis(250);

mod children;
mod commands;
use children::child_message;

/// A browser caret counts UTF-16 code units. Reject a split surrogate pair.
pub(crate) fn file_position(text: &str, at: u32) -> Option<usize> {
    let mut left = at as usize;
    for (byte, c) in text.char_indices() {
        if left == 0 {
            return Some(byte);
        }
        left = left.checked_sub(c.len_utf16())?;
    }
    (left == 0).then_some(text.len())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum AttachmentKind {
    Image,
    Audio,
    Text,
    Blob,
}

impl AttachmentKind {
    pub(crate) fn for_mime(mime: &str) -> Option<Self> {
        match mime {
            "image/png" | "image/jpeg" | "image/webp" | "image/gif" => Some(Self::Image),
            "audio/wav" | "audio/mpeg" | "audio/webm" | "audio/ogg" | "audio/mp4" => {
                Some(Self::Audio)
            }
            "text/plain" | "text/markdown" | "application/json" | "text/csv" => Some(Self::Text),
            "application/pdf" | "application/octet-stream" | "video/mp4" | "video/webm" => {
                Some(Self::Blob)
            }
            _ => None,
        }
    }
}

enum Turn {
    Idle,
    Running(oneshot::Sender<()>),
    Cancelling,
}

struct Child {
    reported: std::time::Instant,
    updates: Updates,
    host: crate::host::Host,
    active: bool,
    cancelling: bool,
    cancellable: bool,
    background: Option<Vec<String>>,
    options: Option<Vec<ConfigOption>>,
    commands: Option<Vec<tuki_protocol::SlashCommand>>,
    title: Option<String>,
    description: Option<String>,
    state: Option<String>,
    parent: String,
    cwd: Option<std::path::PathBuf>,
    directories: Option<Vec<std::path::PathBuf>>,
}

pub(super) struct Session {
    claude: bool,
    commands: mpsc::Sender<Command>,
    events: mpsc::Receiver<Event>,
    worker: JoinHandle<()>,
    id: Option<String>,
    replay: Option<String>,
    importing: bool,
    finishing_load: bool,
    after_load: std::collections::VecDeque<Event>,
    startup_commands: Option<(acp::SessionId, acp::AvailableCommandsUpdate)>,
    turn: Turn,
    browser_stop: Option<tokio::sync::watch::Sender<bool>>,
    calls: tuki_protocol::Usage,
    grants: std::collections::HashMap<(String, String, String), std::time::Instant>,
    child_cancel: mpsc::Sender<(String, std::time::Instant)>,
    children: std::collections::HashMap<String, Child>,
    withdrawn: std::collections::VecDeque<String>,
    root: std::path::PathBuf,
    directories: Vec<std::path::PathBuf>,
    legacy_mode: bool,
    requested_mode: Option<String>,
    config: Vec<ConfigOption>,
    updates: Updates,
    host: crate::host::Host,
    output_tick: tokio::time::Interval,
    published_terminals: bool,
}

impl Session {
    pub fn start(launch: Launch, access: Option<&crate::mcp::Access>) -> Self {
        let (commands, rx) = mpsc::channel(4);
        let (tx, events) = mpsc::channel(32);
        let replay = launch.resume.clone();
        let importing = launch.import;
        let (child_cancel, child_rx) = mpsc::channel(32);
        let claude = launch.claude;
        let root = launch.cwd.clone();
        let directories = launch
            .setup
            .as_ref()
            .map(|s| s.directories.clone())
            .unwrap_or_default();
        let host = crate::host::Host::new(launch.checkpoints.clone(), launch.processes.clone());
        let worker = tokio::spawn(async move {
            if let Err(error) = agent::run(launch, rx, child_rx, tx.clone()).await {
                // ACP error data can include stderr and provider credentials.
                tracing::warn!(code = ?error.code, "agent stopped");
                let _ = tx
                    .send(Event::Message(agent::failure::message(&error)))
                    .await;
            }
        });
        Self {
            claude,
            commands,
            events,
            worker,
            id: None,
            replay,
            importing,
            finishing_load: false,
            after_load: Default::default(),
            startup_commands: None,
            turn: Turn::Idle,
            browser_stop: access.map(crate::mcp::Access::browser_stop),
            calls: Default::default(),
            grants: Default::default(),
            child_cancel,
            children: Default::default(),
            withdrawn: Default::default(),
            root,
            directories,
            legacy_mode: false,
            requested_mode: None,
            config: Vec::new(),
            updates: Updates::default(),
            output_tick: tokio::time::interval(PREVIEW_INTERVAL),
            published_terminals: false,
            host,
        }
    }

    // A v1 modes list is independent of configOptions. Keep its current
    // value across a settings refresh, including unsolicited notifications.
    fn settings(
        &self,
        mut options: Vec<ConfigOption>,
        confirmed_mode: Option<String>,
        confirmed_config: Option<String>,
    ) -> ServerMessage {
        if self.legacy_mode
            && let Some(mode) = self.config.iter().find(|o| o.id == "mode")
        {
            options.push(mode.clone());
        }
        ServerMessage::Config {
            options,
            confirmed_mode,
            confirmed_config,
        }
    }

    fn mode_changed(&self, value: String, confirmed: bool) -> Option<ServerMessage> {
        let mut options = self.config.clone();
        options
            .iter_mut()
            .find(|o| o.id == "mode")?
            .value
            .clone_from(&value);
        Some(ServerMessage::Config {
            options,
            confirmed_config: confirmed.then(|| "mode".to_owned()),
            confirmed_mode: confirmed.then_some(value),
        })
    }

    fn withdrawal(&mut self) -> Option<String> {
        self.withdrawn
            .pop_front()
            .or_else(|| self.updates.withdrawn())
            .or_else(|| self.host.withdrawn())
            .or_else(|| {
                self.children
                    .values_mut()
                    .find_map(|c| c.updates.withdrawn().or_else(|| c.host.withdrawn()))
            })
    }
    pub async fn next(&mut self) -> Option<ServerMessage> {
        if let Some(id) = &self.id
            && let Some((owner, commands)) = self.startup_commands.take()
            && *owner.0 == *id
        {
            return Some(updates::commands(commands));
        }
        loop {
            if let Some(request_id) = self.withdrawal() {
                return Some(ServerMessage::Withdraw { request_id });
            }
            if let Some(message) = self
                .host
                .preview()
                .or_else(|| self.children.values_mut().find_map(|c| c.host.preview()))
            {
                return Some(message);
            }
            let pending = self.updates.outstanding().next().is_some()
                || self.host.waiting()
                || self.host.outstanding().next().is_some()
                || self.children.values().any(|c| {
                    c.updates.outstanding().next().is_some()
                        || c.host.waiting()
                        || c.host.outstanding().next().is_some()
                });
            let capture = self.published_terminals
                || self.host.running()
                || self.children.values().any(|c| c.host.running());
            let event = if !self.finishing_load
                && let Some(event) = self.after_load.pop_front()
            {
                event
            } else {
                tokio::select! {
                    e=self.events.recv()=>e?,
                    _ = self.output_tick.tick(), if capture && self.id.is_some() => {
                        self.output_tick.reset();
                        let mut previews = Vec::new();
                        if let Some(owner) = &self.id {
                            self.host.previews(owner, &self.updates, &mut previews);
                        }
                        for (id, child) in &self.children {
                            child.host.previews(id, &child.updates, &mut previews);
                        }
                        if previews.is_empty() && !self.published_terminals { continue; }
                        self.published_terminals = !previews.is_empty();
                        return Some(ServerMessage::LiveOutput { hosted: true, previews });
                    }
                    ()=tokio::time::sleep(Duration::from_millis(100)),if pending=>continue,
                }
            };
            // Complete the handshake before forwarding live work that raced it.
            // Request-scoped questions may be needed to finish setup itself.
            if self.finishing_load
                && !matches!(
                    &event,
                    Event::Message(_)
                        | Event::Work(..)
                        | Event::LegacyConfig(_)
                        | Event::Complete(_)
                )
                && !matches!(&event,Event::Question(r,_) if matches!(r.scope(),acp::ElicitationScope::Request(_)))
            {
                if self.after_load.len() >= 256 {
                    self.worker.abort();
                    return Some(ServerMessage::error(
                        "Too many updates during session setup.",
                    ));
                }
                self.after_load.push_back(event);
                continue;
            }
            let mut message = match event {
                Event::Loaded => {
                    self.finishing_load = true;
                    continue;
                }
                Event::Message(ServerMessage::Extension { .. })
                    if self.id.is_none() && !self.importing =>
                {
                    continue;
                }
                Event::Message(ServerMessage::ChildMessage { ref session_id, .. })
                    if !self.children.contains_key(session_id) =>
                {
                    continue;
                }
                Event::Work(ServerMessage::Work { ref owner, .. }, _)
                | Event::Message(ServerMessage::Extension { ref owner, .. })
                    if self.id.as_ref().or(self.replay.as_ref()) != Some(owner)
                        && !self.children.contains_key(owner) =>
                {
                    continue;
                }
                Event::Foreground {
                    stop,
                    state,
                    background,
                } => {
                    if matches!(self.turn, Turn::Idle) {
                        self.calls = Default::default();
                        self.turn = Turn::Running(stop);
                    }
                    ServerMessage::WorkState { state, background }
                }
                Event::LegacyConfig(options) => {
                    self.legacy_mode = true;
                    ServerMessage::Config {
                        options,
                        confirmed_config: None,
                        confirmed_mode: None,
                    }
                }
                Event::ModeChanged(value) => self.mode_changed(value, true)?,
                Event::Message(ServerMessage::Config {
                    options,
                    confirmed_mode,
                    confirmed_config,
                }) => self.settings(options, confirmed_mode, confirmed_config),
                Event::Work(message, reported) => {
                    if let ServerMessage::Work {
                        owner,
                        kind,
                        id,
                        cancellable,
                        ..
                    } = &message
                    {
                        let key = (owner.clone(), kind.clone(), id.clone());
                        if *cancellable {
                            self.grants.insert(key, reported);
                        } else {
                            self.grants.remove(&key);
                        }
                    }
                    message
                }
                Event::Message(message) => message,
                Event::Compaction(owner, update) => {
                    if self.id.as_ref().or(self.replay.as_ref()) == Some(&owner) {
                        self.updates.compaction(*update)
                    } else if let Some(child) = self.children.get_mut(&owner) {
                        child.updates.compaction(*update)
                    } else {
                        continue;
                    }
                }
                Event::Cursor(owner, _) | Event::Rewound(owner, _)
                    if self.id.as_ref().or(self.replay.as_ref()) != Some(&owner)
                        || (self.id.is_none() && !self.importing) =>
                {
                    continue;
                }
                Event::Cursor(_, update) => {
                    let Some(message) = self.updates.cursor(*update) else {
                        continue;
                    };
                    message
                }
                Event::Rewound(_, cursor) => self.updates.rewound(cursor),
                Event::SessionUsage(owner, usage) => {
                    if self.id.as_ref().or(self.replay.as_ref()) != Some(&owner) {
                        continue;
                    }
                    ServerMessage::Usage(usage)
                }
                Event::Tokens(r) => {
                    if self.id.as_ref() == Some(&r.owner)
                        && matches!(self.turn, Turn::Running(_) | Turn::Cancelling)
                    {
                        accumulate(&mut self.calls, r.usage);
                        ServerMessage::Usage(self.calls.clone())
                    } else if self.children.get(&r.owner).is_some_and(|c| c.active) {
                        ServerMessage::ChildText {
                            session_id: r.owner,
                            attachments: None,
                            text: format!(
                                "\n{} used {} tokens.\n",
                                r.model.as_deref().unwrap_or("Subagent"),
                                r.usage.total_tokens.unwrap_or_default()
                            ),
                        }
                    } else {
                        continue;
                    }
                }
                Event::Complete(key) => {
                    let Some(label) = self.updates.urls.remove(&key).or_else(|| {
                        self.children
                            .values_mut()
                            .find_map(|c| c.updates.urls.remove(&key))
                    }) else {
                        continue;
                    };
                    notice(&format!("Completed: {label}"))
                }
                Event::Child(report) => {
                    let Some(message) = self.child_report(report) else {
                        continue;
                    };
                    message
                }
                // Claude reports automatic Remote Control startup with a private
                // session link. Drop only this success event before projecting
                // notices into the transcript. Explicit command replies are text.
                Event::Update(update)
                    if self.claude
                        && matches!(&update.update, acp::SessionUpdate::Notice(n)
                            if n.severity == acp::NoticeSeverity::Info
                                && n.title == "Remote Control connected") =>
                {
                    continue;
                }
                Event::Update(update)
                    if matches!(update.update, acp::SessionUpdate::SubagentUpdate(_)) =>
                {
                    let parent = update.session_id.to_string();
                    let acp::SessionUpdate::SubagentUpdate(s) = update.update else {
                        continue;
                    };
                    let Some(m) = self.child(&parent, s, None) else {
                        continue;
                    };
                    if self.id.is_none() && !self.importing {
                        continue;
                    }
                    m
                }
                Event::Update(update)
                    if self.id.is_none() && !self.importing && self.replay.is_some() =>
                {
                    if let acp::SessionUpdate::AvailableCommandsUpdate(commands) = update.update {
                        self.startup_commands = Some((update.session_id, commands));
                    }
                    continue;
                }
                // session/load replays the transcript before responding. The client already has it.
                Event::Update(update)
                    if self.id.as_deref().or(self.replay.as_deref())
                        == Some(&update.session_id.0) =>
                {
                    let result = match update.update {
                        acp::SessionUpdate::CurrentModeUpdate(mode) => {
                            self.mode_changed(mode.current_mode_id.to_string(), false)
                        }
                        acp::SessionUpdate::ConfigOptionUpdate(update) => Some(self.settings(
                            updates::config_options(update.config_options),
                            None,
                            None,
                        )),
                        acp::SessionUpdate::CursorUpdate(update) => agent::convert(update)
                            .ok()
                            .and_then(|update| self.updates.cursor(update)),
                        other => self.updates.message(other),
                    };
                    let Some(message) = result else {
                        continue;
                    };
                    message
                }
                Event::Update(update)
                    if self.children.contains_key(update.session_id.0.as_ref()) =>
                {
                    let Some(message) =
                        self.child_output(update.session_id.to_string(), update.update)
                    else {
                        continue;
                    };
                    message
                }
                Event::Update(update) => {
                    // Discovery can finish before new/resume returns the session ID.
                    if self.id.is_none()
                        && let acp::SessionUpdate::AvailableCommandsUpdate(commands) = update.update
                    {
                        self.startup_commands = Some((update.session_id, commands));
                    }
                    continue;
                }
                Event::Question(request, reply) => {
                    let updates = match request.scope() {
                        acp::ElicitationScope::Session(scope)
                            if self.id.as_deref() == Some(&scope.session_id.0)
                                && !matches!(self.turn, Turn::Cancelling) =>
                        {
                            Some(&mut self.updates)
                        }
                        acp::ElicitationScope::Session(scope) => self
                            .children
                            .get_mut(scope.session_id.0.as_ref())
                            .filter(|c| c.active)
                            .map(|c| &mut c.updates),
                        acp::ElicitationScope::Request(_) => Some(&mut self.updates),
                        _ => None,
                    };
                    let Some(updates) = updates else {
                        let _ = reply.respond(acp::CreateElicitationResponse::new(
                            acp::ElicitationAction::Cancel,
                        ));
                        continue;
                    };
                    let Some(m) = updates.question(*request, reply) else {
                        continue;
                    };
                    m
                }
                Event::Host(request) => {
                    let owner = request.owner().to_string();
                    if self.id.as_ref() != Some(&owner) && !self.children.contains_key(&owner) {
                        crate::host::deny(*request);
                        continue;
                    }
                    let roots = self.roots(&owner);
                    let (host, updates, allowed) =
                        if let Some(child) = self.children.get_mut(&owner) {
                            (&mut child.host, &mut child.updates, child.active)
                        } else {
                            (
                                &mut self.host,
                                &mut self.updates,
                                self.id.as_ref() == Some(&owner)
                                    && matches!(self.turn, Turn::Running(_)),
                            )
                        };
                    let output = host.snapshot(&request);
                    let message = host.request(*request, &roots, &self.root, allowed);
                    if let Some((id, text)) = output
                        && let Some(card) = updates.terminal(id, text)
                    {
                        if host.owner.is_some() {
                            return Some(child_message(owner, card));
                        }
                        return Some(card);
                    }
                    let Some(m) = message else { continue };
                    m
                }
                Event::Permission(request, responder) => {
                    let owner = request.session_id.0.as_ref();
                    if let Some(c) = self.children.get_mut(owner).filter(|c| c.active) {
                        c.updates.request(*request, responder)
                    } else if self.id.as_deref() == Some(owner)
                        && matches!(self.turn, Turn::Running(_))
                    {
                        self.updates.request(*request, responder)
                    } else {
                        let _ = responder.respond(acp::RequestPermissionResponse::new(
                            acp::RequestPermissionOutcome::Cancelled,
                        ));
                        continue;
                    }
                }
            };
            // A provider finishing concurrently with Stop may report end_turn.
            // Report the user's cancellation so the client won't run its queue.
            if matches!(
                message,
                ServerMessage::QuotaExceeded {
                    rejected: false,
                    ..
                }
            ) && matches!(self.turn, Turn::Cancelling)
            {
                message = ServerMessage::TurnEnded {
                    stop_reason: "cancelled".into(),
                };
            }
            if let ServerMessage::TurnEnded { stop_reason } = &mut message
                && matches!(self.turn, Turn::Cancelling)
            {
                *stop_reason = "cancelled".into();
            }
            match &mut message {
                ServerMessage::Session { session_id, .. } => {
                    self.id = Some(session_id.clone());
                    self.replay = None;
                    // The association survives replay, but no grants or cancellation capability do.
                    for child in self.children.values_mut() {
                        child.active = true;
                    }
                }
                ServerMessage::Config {
                    options,
                    confirmed_mode,
                    ..
                } => {
                    let previous = self.config.iter().find(|o| o.id == "mode");
                    let mode = options.iter().find(|o| o.id == "mode");
                    // A replacement list cannot silently clear full access. Legacy
                    // v1 modes have already been merged into the list by settings().
                    let lost_mode =
                        mode.is_none() && previous.is_some_and(|o| updates::full_access(&o.value));
                    let unsupported = mode.is_some_and(|o| {
                        !o.choices.iter().any(|choice| choice.id == o.value)
                            || (!matches!(
                                o.value.as_str(),
                                "default"
                                    | "plan"
                                    | "read-only"
                                    | "auto"
                                    | "acceptEdits"
                                    | "agent"
                                    | "workspace-write"
                            ) && self.requested_mode.as_ref() != Some(&o.value)
                                && previous.is_none_or(|prev| prev.value != o.value))
                    });
                    if lost_mode || unsupported || agent::duplicate_modes(options) {
                        self.cancel();
                        self.worker.abort();
                        return Some(ServerMessage::error(if lost_mode {
                            "Agent stopped reporting its approval mode. Session stopped."
                        } else {
                            "Agent switched to an unsupported approval mode. Session stopped."
                        }));
                    }
                    if confirmed_mode.is_some() && confirmed_mode == &self.requested_mode {
                        self.requested_mode = None;
                    } else if let Some(requested) = &self.requested_mode
                        && let Some(mode) = options
                            .iter_mut()
                            .find(|o| o.id == "mode" && &o.value == requested)
                        && let Some(previous) = previous
                    {
                        // An agent may announce the requested mode before the RPC
                        // succeeds or rejects. Other settings can still refresh.
                        mode.clone_from(previous);
                    }
                    self.finishing_load = false;
                    self.config.clone_from(options);
                }
                ServerMessage::TurnEnded { .. }
                | ServerMessage::QuotaExceeded { .. }
                | ServerMessage::Error { .. } => {
                    self.turn = Turn::Idle;
                    self.updates.finish_turn(&self.host);
                    self.host.clear();
                }
                _ => {}
            }
            return Some(message);
        }
    }

    pub async fn close(mut self) {
        self.cancel();
        drop(self.commands);
        self.events.close();
        // ACP closes stdin first. A stuck adapter must not block application shutdown.
        if timeout(Duration::from_millis(1500), &mut self.worker)
            .await
            .is_err()
        {
            self.worker.abort();
            let _ = self.worker.await;
        }
    }
}

// The UI merges usage snapshots. Publish a running total so legacy prompt
// totals can replace it without counting the same model calls twice.
fn accumulate(total: &mut tuki_protocol::Usage, delta: tuki_protocol::Usage) {
    for (slot, value) in [
        (&mut total.total_tokens, delta.total_tokens),
        (&mut total.input_tokens, delta.input_tokens),
        (&mut total.output_tokens, delta.output_tokens),
        (&mut total.thought_tokens, delta.thought_tokens),
        (&mut total.cached_read_tokens, delta.cached_read_tokens),
        (&mut total.cached_write_tokens, delta.cached_write_tokens),
    ] {
        if let Some(value) = value {
            *slot = Some(slot.unwrap_or_default().saturating_add(value));
        }
    }
}

pub(crate) fn notice(message: &str) -> ServerMessage {
    ServerMessage::Notice {
        failed_session_change: None,
        message: message.into(),
    }
}

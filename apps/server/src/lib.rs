//! HTTP and WebSocket surface of the tuki server.

mod agent;
pub mod app_definition;
pub mod backups;
pub mod browser;
mod host;
pub mod mcp;
pub mod paths;
mod project;
mod proxy;
pub mod runtime;
mod snapshot;
pub use proxy::ProxyChains;
mod session;
pub mod storage;
mod suggestions;
mod updates;
mod uploads;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::Deserialize;
use tokio::sync::{mpsc, watch};
use tuki_protocol::{BrowserHost, ClientMessage, PROTOCOL_VERSION, ServerMessage};

use crate::browser::Browser;
use crate::session::Session;

/// A packaged server must match the desktop build that owns its profile.
pub const SERVER_VERSION: &str = match option_env!("TUKI_BUILD_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

/// Shared configuration set by the launcher, never by a WebSocket client.
pub struct AppState {
    pub jobs: Arc<runtime::Jobs>,
    pub storage: Option<storage::Store>,
    pub client: Option<(String, String)>,
    /// Clients must present this in the WebSocket URL when set.
    pub token: Option<String>,
    /// Used when the client doesn't specify a project.
    pub workspace: PathBuf,
    /// Default Claude adapter command.
    pub claude: Option<Vec<String>>,
    /// Optional Codex adapter command.
    pub codex: Option<Vec<String>>,
    /// Launcher-owned manifest. Re-read for new connections so active turns survive changes.
    pub agents_file: Option<PathBuf>,
    /// Trusted startup configuration, applied only after resolving an enabled agent.
    pub proxy_chains: ProxyChains,
    /// This server's own MCP endpoint, as agents on this host reach it.
    pub mcp_url: Option<String>,
    /// Per-thread bearer tokens for the MCP tools.
    pub tools: Arc<mcp::Tools>,
    /// The environment's browser, shared by every client and agent.
    pub browser: Browser,
    /// The exact Vite origin in development.
    pub renderer_origin: Option<String>,
    /// Flips to true on shutdown so live connections release their agents.
    pub shutdown: watch::Receiver<bool>,
}

/// Builds the health check and authenticated WebSocket routes.
pub fn router(state: AppState) -> Router {
    routes(Arc::new(state))
}
pub fn routes(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/ws", get(ws_upgrade))
        .route("/browser", get(browser_upgrade))
        .route("/browser/host", get(browser_host_upgrade))
        .route("/mcp", post(mcp::endpoint))
        .with_state(state)
}

#[derive(Deserialize)]
struct Adapter {
    #[serde(default)]
    version: String,
    command: Vec<String>,
    enabled: bool,
    #[serde(rename = "installId")]
    install_id: Option<String>,
    #[serde(default)]
    env: HashMap<String, String>,
}

impl Adapter {
    // Earlier installs saved the system Node path. Recognize only
    // npm scripts in the matching managed installation, never custom commands.
    fn legacy_npm(&self) -> bool {
        let (Some(install), [exe, script, ..]) = (&self.install_id, self.command.as_slice()) else {
            return false;
        };
        let (exe, script) = (Path::new(exe), Path::new(script));
        let folder = Path::new("agents").join(install);
        uuid::Uuid::try_parse(install).is_ok()
            && exe.is_absolute()
            && script.is_absolute()
            && matches!(
                exe.file_name().and_then(|n| n.to_str()),
                Some("node" | "node.exe")
            )
            && script.ancestors().any(|p| {
                p.ends_with("node_modules")
                    && p.parent()
                        .and_then(Path::parent)
                        .is_some_and(|dir| dir.ends_with(&folder))
            })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WsParams {
    token: Option<String>,
    workspace: Option<PathBuf>,
    provider: Option<String>,
    session_id: Option<String>,
    #[serde(default)]
    browser_access: bool,
}

#[derive(Deserialize)]
struct BrowserParams {
    token: Option<String>,
}

/// Accepts native clients, which send no Origin, and the app's own renderer.
fn trusted_origin(state: &AppState, headers: &HeaderMap) -> bool {
    headers.get(header::ORIGIN).is_none_or(|origin| {
        state.token.is_some()
            && origin.to_str().is_ok_and(|value| {
                matches!(value, "file://" | "null")
                    || Some(value) == state.renderer_origin.as_deref()
                    || state
                        .client
                        .as_ref()
                        .is_some_and(|(origin, _)| value == origin)
            })
    })
}

/// A viewer of the environment's browser: tab state, commands and streamed frames.
async fn browser_upgrade(
    State(state): State<Arc<AppState>>,
    Query(params): Query<BrowserParams>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if !(state.token.is_some() && params.token == state.token
        || state
            .client
            .as_ref()
            .is_some_and(|(_, token)| Some(token) == params.token.as_ref()))
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if !trusted_origin(&state, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let browser = state.browser.clone();
    upgrade
        .max_message_size(16 * 1024 * 1024)
        .on_upgrade(move |socket| browser::socket::serve_viewer(socket, browser))
}

/// The desktop app that launched this server, relaying CDP for its native tabs.
async fn browser_host_upgrade(
    State(state): State<Arc<AppState>>,
    Query(params): Query<BrowserParams>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if state.token.is_none() || params.token != state.token {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if headers.contains_key(header::ORIGIN) || state.browser.kind() != BrowserHost::Desktop {
        return StatusCode::FORBIDDEN.into_response();
    }
    let browser = state.browser.clone();
    upgrade
        .max_message_size(256 * 1024 * 1024)
        .on_upgrade(move |socket| browser::socket::serve_host(socket, browser))
}

async fn ws_upgrade(
    State(state): State<Arc<AppState>>,
    Query(params): Query<WsParams>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if state.token.is_some() && params.token != state.token {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    // Native clients send no Origin. Browser clients need an authenticated launcher.
    if !trusted_origin(&state, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if state.token.is_none() && (params.workspace.is_some() || params.session_id.is_some()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if params
        .workspace
        .as_ref()
        .is_some_and(|path| !path.is_absolute())
        || params
            .session_id
            .as_ref()
            .is_some_and(|id| id.is_empty() || id.len() > 1024 || id.contains(char::is_control))
    {
        return StatusCode::BAD_REQUEST.into_response();
    }

    if state.token.is_none()
        && (state.storage.is_some()
            || state.claude.is_some()
            || state.codex.is_some()
            || state.agents_file.is_some())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let (config, access, tool_events) = match prepare(&state, params).await {
        Ok(prepared) => prepared,
        Err(status) => return status.into_response(),
    };
    upgrade
        .max_message_size(16 * 1024 * 1024)
        .on_upgrade(move |mut socket| async move {
            tracing::info!("client connected");
            serve_client(
                &mut socket,
                state.shutdown.clone(),
                config,
                access,
                tool_events,
            )
            .await;
            tracing::info!("client disconnected");
        })
}

type Prepared = (
    Option<agent::Launch>,
    Option<mcp::Access>,
    Option<mpsc::UnboundedReceiver<ServerMessage>>,
);
async fn prepare(state: &AppState, params: WsParams) -> Result<Prepared, StatusCode> {
    let provider = params.provider.as_deref().unwrap_or("claude");
    let cwd = params.workspace.unwrap_or_else(|| state.workspace.clone());
    if !project::available(&cwd).await {
        return Err(StatusCode::FAILED_DEPENDENCY);
    }
    let mut config = adapter_launch(state, provider, cwd).await?;
    if let Some(launch) = config.as_mut() {
        launch.resume = params.session_id;
        if let Some(url) = &state.mcp_url {
            let (access, events) = state.tools.grant(launch.cwd.clone(), params.browser_access);
            launch.mcp = Some((url.clone(), access.token().to_owned()));
            return Ok((config, Some(access), Some(events)));
        }
    }
    Ok((config, None, None))
}

/// Explain a failed launch without repeating adapter output.
fn unavailable(status: StatusCode) -> &'static str {
    match status {
        StatusCode::GONE => runtime::accounts::MISSING_FOLDER,
        StatusCode::FAILED_DEPENDENCY => project::UNAVAILABLE,
        StatusCode::CONFLICT => {
            "Another account uses this folder. Check the agent’s profile settings."
        }
        _ => "Enable this agent first.",
    }
}

// Discovery and account requests use the same adapter and proxies without
// granting access to any workspace tools.
async fn adapter_launch(
    state: &AppState,
    provider: &str,
    cwd: PathBuf,
) -> Result<Option<agent::Launch>, StatusCode> {
    let mut env = HashMap::new();
    let node = paths::get().node.clone();
    let agent_id = tuki_protocol::agent_of(provider);
    let (config, use_node) = match agent_id {
        "claude" if state.claude.is_some() => (state.claude.clone(), true),
        "codex" if state.codex.is_some() => (state.codex.clone(), true),
        id if matches!(id, "claude" | "codex") || id.starts_with("registry-") => {
            let data = if let Some(path) = &state.agents_file {
                tokio::fs::read(path).await.ok()
            } else if let Some(store) = &state.storage {
                store
                    .run(storage::Operation::Agents)
                    .await
                    .ok()
                    .and_then(|v| serde_json::to_vec(&v).ok())
            } else {
                None
            };
            let Some(data) = data else {
                if matches!(id, "claude" | "codex") {
                    return Ok(None);
                }
                return Err(StatusCode::BAD_REQUEST);
            };
            let Ok(mut allowed) = serde_json::from_slice::<HashMap<String, Adapter>>(&data) else {
                return Err(StatusCode::SERVICE_UNAVAILABLE);
            };
            if matches!(id, "claude" | "codex") && !allowed.contains_key(id) {
                return Ok(None);
            }
            let Some(mut adapter) = allowed.remove(id).filter(|agent| agent.enabled) else {
                return Err(StatusCode::BAD_REQUEST);
            };
            if provider != agent_id && !runtime::accounts::compatible(agent_id, &adapter.version) {
                return Err(StatusCode::BAD_REQUEST);
            }
            // Only managed npm scripts follow the launcher across app replacements.
            let managed = adapter
                .command
                .first()
                .is_some_and(|exe| exe == "tuki:node")
                || (node.is_some() && adapter.legacy_npm());
            if managed {
                if adapter.install_id.is_none()
                    || !adapter
                        .command
                        .get(1)
                        .is_some_and(|p| Path::new(p).is_absolute())
                {
                    return Err(StatusCode::BAD_REQUEST);
                }
                adapter.command[0]
                    .clone_from(node.as_ref().ok_or(StatusCode::SERVICE_UNAVAILABLE)?);
            }
            env = adapter.env;
            (Some(adapter.command), managed)
        }
        _ => return Err(StatusCode::BAD_REQUEST),
    };
    // ACP and its sign-in terminal share this environment. Leave project terminals untouched.
    if use_node
        && let Some(node) = node
        && config.as_ref().and_then(|argv| argv.first()) == Some(&node)
        && let Some(dir) = Path::new(&node).parent()
    {
        let path = env
            .remove("PATH")
            .map(Into::into)
            .or_else(|| std::env::var_os("PATH"));
        let paths = path.iter().flat_map(std::env::split_paths);
        let path = std::env::join_paths(std::iter::once(dir.to_owned()).chain(paths))
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        env.insert("PATH".into(), path.to_string_lossy().into_owned());
    }
    // Set last, so an account can never start in another account's folder.
    runtime::accounts::apply_profile(state.storage.as_ref(), provider, &mut env).await?;
    Ok(config.map(|command| agent::Launch {
        claude: matches!(agent_id, "claude" | "registry-claude-acp"),
        proxies: state.proxy_chains.for_provider(agent_id),
        env,
        ..base_launch(state, cwd, command)
    }))
}

fn base_launch(state: &AppState, cwd: PathBuf, command: Vec<String>) -> agent::Launch {
    agent::Launch {
        checkpoints: Default::default(),
        processes: host::Processes::managed(state.jobs.clone(), None),
        claude: false,
        suggestions: agent::Suggestions::On,
        command,
        proxies: Vec::new(),
        env: Default::default(),
        cwd,
        idle_settings: None,
        resume: None,
        purpose: agent::Purpose::Session,
        setup: None,
        project_instructions: None,
        context_guide: None,
        fork: None,
        cursor: None,
        import: false,
        mcp: None,
    }
}

async fn next_tool_event(
    events: &mut Option<mpsc::UnboundedReceiver<ServerMessage>>,
) -> Option<ServerMessage> {
    match events {
        Some(events) => events.recv().await,
        None => std::future::pending().await,
    }
}

async fn serve_client(
    socket: &mut WebSocket,
    mut shutdown: watch::Receiver<bool>,
    mut config: Option<agent::Launch>,
    access: Option<mcp::Access>,
    mut tool_events: Option<mpsc::UnboundedReceiver<ServerMessage>>,
) {
    let hello = ServerMessage::Hello {
        server_version: SERVER_VERSION.to_owned(),
        protocol_version: PROTOCOL_VERSION,
    };
    if send(socket, &hello).await.is_err() {
        return;
    }

    let mut agent: Option<Session> = None;
    loop {
        let reply = tokio::select! {
            _ = shutdown.wait_for(|closing| *closing) => break,
            event = next_event(&mut agent) => match event {
                Some(event) => Some(event),
                None => break,
            },
            Some(event) = next_tool_event(&mut tool_events) => Some(event),
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(text))) => decode_command(&text, &mut config, &mut agent, access.as_ref()),
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => None,
            }
        };
        let mut reply = reply;
        if let Some(ServerMessage::Config { options, .. }) = &mut reply
            && let Some(mode) = options.iter_mut().find(|o| o.id == "mode")
        {
            mode.choices.retain(|c| !updates::full_access(&c.id));
        }
        if let Some(message) = reply
            && send(socket, &message).await.is_err()
        {
            break;
        }
    }
    if let Some(agent) = agent {
        agent.close().await;
    }
}

async fn next_event(agent: &mut Option<Session>) -> Option<ServerMessage> {
    match agent {
        Some(agent) => agent.next().await,
        None => std::future::pending().await,
    }
}

fn decode_command(
    text: &str,
    config: &mut Option<agent::Launch>,
    agent: &mut Option<Session>,
    access: Option<&mcp::Access>,
) -> Option<ServerMessage> {
    let message = match serde_json::from_str::<ClientMessage>(text) {
        Ok(message) => message,
        Err(err) => {
            return Some(ServerMessage::error(format!("invalid message: {err}")));
        }
    };
    // The direct socket has no workspace viewer or live confirmation revision.
    if let ClientMessage::SetConfig { config_id, value } = &message
        && config_id == "mode"
        && updates::full_access(value)
    {
        return Some(session::notice(
            "Confirm full access in the thread's approval settings.",
        ));
    }
    dispatch(message, config, agent, access)
}

fn dispatch(
    message: ClientMessage,
    config: &mut Option<agent::Launch>,
    agent: &mut Option<Session>,
    access: Option<&mcp::Access>,
) -> Option<ServerMessage> {
    if let ClientMessage::BrowserAccess { enabled } = message {
        tracing::debug!(enabled, "browser access changed");
        if let Some(access) = access {
            access.set_browser(enabled);
        }
        return None;
    }
    if let Some(mut launch) = config.take() {
        match &message {
            ClientMessage::StartConfigured {
                instructions,
                replace,
                directories,
                servers,
                initial,
                protocol: _,
                operation,
                source_id,
                cursor_id,
            } => {
                match operation.as_deref() {
                    Some("import") => {
                        launch.resume = source_id.clone();
                        launch.import = true;
                    }
                    Some("fork" | "forkAt") => {
                        launch.fork = source_id.clone();
                        launch.cursor = cursor_id.clone();
                    }
                    _ => {}
                }
                launch.setup = Some(agent::Setup {
                    servers: servers.clone(),
                    initial: initial.clone(),
                    instructions: instructions.clone(),
                    replace: *replace,
                    directories: directories.iter().map(PathBuf::from).collect(),
                });
            }
            ClientMessage::Account { method, logout, .. } => {
                launch.purpose = agent::Purpose::Account(method.clone(), *logout)
            }
            ClientMessage::ForkAt {
                session_id,
                cursor_id,
            } => {
                launch.fork = Some(session_id.clone());
                launch.cursor = Some(cursor_id.clone());
            }
            ClientMessage::Fork { session_id } => launch.fork = Some(session_id.clone()),
            ClientMessage::Import { session_id } => {
                launch.resume = Some(session_id.clone());
                launch.import = true;
            }
            _ => {}
        }
        *agent = Some(Session::start(launch, access));
    }
    match agent {
        Some(agent) => agent.handle(message),
        None => Some(ServerMessage::error(
            "no agent is configured for this provider",
        )),
    }
}

async fn send(socket: &mut WebSocket, message: &ServerMessage) -> Result<(), ()> {
    let json = serde_json::to_string(message).expect("server messages always serialize");
    // A stalled renderer must not pin an agent indefinitely during shutdown.
    tokio::time::timeout(
        Duration::from_secs(5),
        socket.send(Message::Text(json.into())),
    )
    .await
    .map_err(|_| ())?
    .map_err(|_| ())
}

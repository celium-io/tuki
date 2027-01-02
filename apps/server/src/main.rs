//! `tuki-server` binary.
//!
//! Configuration (environment):
//! - `TUKI_HOST` (default `127.0.0.1`) and `TUKI_PORT` (default `0`, any free port)
//! - `TUKI_TOKEN`: required `?token=` for WebSocket clients; required when an adapter is configured
//! - `TUKI_WORKSPACE`: directory the agent works in (default: the current directory)
//! - `TUKI_CODEX_COMMAND`: optional JSON array containing executable and arguments
//! - `TUKI_AGENTS_FILE`: launcher-managed map of additional ACP commands
//! - `TUKI_ACP_PROXY_CHAINS`: absolute path to trusted per-provider proxy chains
//! - `TUKI_BROWSER_HOST`: `desktop` when the launching desktop app hosts browser
//!   tabs natively; otherwise the server runs a headless Chromium
//! - `TUKI_BROWSER`: a Chromium-based browser to run headless instead of the
//!   downloaded Chrome for Testing build, for example Brave
//! - `TUKI_RENDERER_ORIGIN`: exact origin of the desktop development server
//! - `TUKI_REMOTE_ORIGIN` and `TUKI_REMOTE_PORT`: private HTTPS origin and
//!   dedicated loopback proxy port for paired phones. Set both to opt in.
//! - `TUKI_LINKED_HOSTS`: `1` lets hosts link to each other. Off by default.
//! - `TUKI_REMOTE_EXECUTION`: `1` enables Git-backed tasks on control links. Off by default.
//! - `TUKI_PUSH_RELAY_FILE`: absolute path to the optional local push relay descriptor.
//!
//! Arguments: `tuki-server [--standalone] [--maintenance] [--exit-on-stdin-eof] [--require-project] [-- <agent command>...]`
//! - `--standalone`: start or reuse the local profile and report the profile and port.
//!   Uses TUKI_DATA_DIR or the desktop default and optional TUKI_CLAUDE_ADAPTER
//!   and TUKI_CODEX_ADAPTER scripts. Other modes report JSON to their launcher.
//! - `--maintenance`: standalone setup with only health and local administration.
//! - `--exit-on-stdin-eof`: exit when stdin closes, so the server never outlives
//!   the desktop app that launched it, even if that app crashes.
//! - `--require-project`: start a fresh profile in No Project. Use an explicit
//!   or saved directory when provided, asking the launcher if unavailable.
//! - Everything after `--` is the ACP agent to launch for each client, for example
//!   `-- node path/to/claude-agent-acp/dist/index.js`.
//!
//! Logs go to stderr.

mod standalone;

use std::error::Error;
use std::io::Write as _;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;

use tokio::net::TcpListener;
use tokio::sync::watch;
use tracing_subscriber::EnvFilter;
use tuki_protocol::{BrowserHost, LaunchEvent, PROTOCOL_VERSION, PhoneFailure, StartupFailure};
use tuki_server::browser::Browser;
use tuki_server::{
    AppState, ProxyChains, routes, runtime,
    storage::{Operation, Store, sqlite::Sqlite},
};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args == ["--check-browser-libraries"] {
        println!("{}", tuki_server::browser::dependency_check());
        return Ok(());
    }
    if args.first().is_some_and(|flag| flag == "--backup") {
        // Offline maintenance must never start a listener, load proxies or launch an adapter.
        return tuki_server::backups::run(&args[1..]);
    }
    let desktop = args.first().is_some_and(|arg| arg == "--desktop-launch");
    let result = run(&args[usize::from(desktop)..], desktop).await;
    if desktop && let Err(error) = &result {
        // Errors can contain user text from malformed rows. Only send the category.
        announce(&LaunchEvent::StartupFailed {
            reason: startup_failure(error.as_ref()),
        })?;
        return Err("Could not start the desktop server.".into());
    }
    result.map_err(startup_message)
}

fn startup_message(error: Box<dyn Error + Send + Sync>) -> Box<dyn Error + Send + Sync> {
    if matches!(startup_failure(error.as_ref()), StartupFailure::DiskFull) {
        return "Not enough disk space to start Tuki. Free up space and try again.".into();
    }
    error
}

#[test]
fn full_disk_has_a_recovery_step_for_the_standalone_server() {
    let sqlite = rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_FULL),
        Some("private database path".into()),
    );
    for error in [
        Box::new(sqlite) as Box<dyn Error + Send + Sync>,
        Box::new(std::io::Error::from(std::io::ErrorKind::StorageFull)),
    ] {
        let message = startup_message(error).to_string();
        assert!(message.contains("Free up space"));
        assert!(!message.contains("private"));
    }
    assert_eq!(startup_message("other".into()).to_string(), "other");
}

fn startup_failure(error: &(dyn Error + 'static)) -> StartupFailure {
    use rusqlite::ErrorCode as Code;
    use std::io::ErrorKind;
    use tuki_server::storage::sqlite::ProfileError;
    if let Some(error) = error.downcast_ref::<ProfileError>() {
        return match error {
            ProfileError::Empty => StartupFailure::DamagedDatabase,
            ProfileError::Unrecognized => StartupFailure::WrongDatabase,
            ProfileError::Newer => StartupFailure::NewerProfile,
            ProfileError::InvalidRecord => StartupFailure::UnreadableConversation,
        };
    }
    if let Some(error) = error.downcast_ref::<rusqlite::Error>() {
        return match error.sqlite_error_code() {
            Some(Code::DatabaseCorrupt) => StartupFailure::DamagedDatabase,
            Some(Code::NotADatabase) => StartupFailure::WrongDatabase,
            Some(Code::ReadOnly | Code::PermissionDenied | Code::CannotOpen) => {
                StartupFailure::PermissionDenied
            }
            Some(Code::DatabaseBusy | Code::DatabaseLocked) => StartupFailure::Busy,
            Some(Code::DiskFull) => StartupFailure::DiskFull,
            _ => StartupFailure::Unknown,
        };
    }
    if let Some(error) = error.downcast_ref::<std::io::Error>() {
        return match error.kind() {
            ErrorKind::PermissionDenied => StartupFailure::PermissionDenied,
            ErrorKind::StorageFull => StartupFailure::DiskFull,
            _ => StartupFailure::Unknown,
        };
    }
    if error.is::<serde_json::Error>() {
        return StartupFailure::UnreadableConversation;
    }
    StartupFailure::Unknown
}

async fn run(args: &[String], desktop: bool) -> Result<(), Box<dyn Error + Send + Sync>> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .with_writer(std::io::stderr)
        .init();

    let (flags, agent_command) = match args.iter().position(|arg| arg == "--") {
        Some(split) => (&args[..split], args[split + 1..].to_vec()),
        None => (args, Vec::new()),
    };
    if flags.iter().any(|arg| {
        !matches!(
            arg.as_str(),
            "--standalone" | "--maintenance" | "--exit-on-stdin-eof" | "--require-project"
        )
    }) {
        return Err("Unknown server option.".into());
    }
    let exit_on_stdin_eof = flags.iter().any(|arg| arg == "--exit-on-stdin-eof");
    let standalone = flags.iter().any(|arg| arg == "--standalone");
    let maintenance = flags.iter().any(|arg| arg == "--maintenance");
    if maintenance && !standalone {
        return Err("--maintenance requires --standalone".into());
    }
    let require_project = flags.iter().any(|arg| arg == "--require-project");
    if standalone && (require_project || !agent_command.is_empty()) {
        return Err(
            "--standalone cannot be combined with --require-project or an agent command".into(),
        );
    }
    let paths = tuki_server::paths::Paths::init(standalone)?;
    let data = paths.data.as_deref();
    // Validate raw launches before touching the profile. Attaching to a running
    // host must not load the second caller's adapters or proxy configuration.
    let raw = if standalone {
        None
    } else {
        Some(from_env(agent_command, data.is_some())?)
    };
    let mut lock = None;
    if let Some(dir) = data {
        std::fs::create_dir_all(dir)?;
        let mut options = std::fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let file = options.open(dir.join("server.lock"))?;
        match file.try_lock() {
            Ok(()) => {}
            Err(std::fs::TryLockError::WouldBlock) if standalone => {
                return standalone::attach(dir).await;
            }
            Err(std::fs::TryLockError::WouldBlock) => {
                return Err("Tuki is already running for this profile.".into());
            }
            Err(std::fs::TryLockError::Error(e)) => return Err(e.into()),
        }
        file.set_len(0)?;
        lock = Some(file);
        // An interrupted owner can leave a descriptor behind during the next startup.
        match std::fs::remove_file(dir.join("running.json")) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    let launch = match raw {
        Some(launch) => launch,
        None => standalone::launch(paths.node.as_deref())?,
    };
    let public = launch.public;
    let listener = TcpListener::bind((launch.host, launch.port)).await?;
    let addr = listener.local_addr()?;
    // Agents run on this host, so they reach the tools on loopback when listening everywhere.
    let local = if addr.ip().is_unspecified() {
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), addr.port())
    } else {
        addr
    };
    let mcp_url = launch
        .token
        .is_some()
        .then(|| format!("http://{local}/mcp"));
    let origin = format!("http://{local}");
    let storage = if let Some(dir) = data {
        let db = Store::new(Sqlite::open(&dir.join("tuki.sqlite3"))?);
        if db
            .run(Operation::Imported {
                source: "legacy-files".into(),
            })
            .await?
            != true
        {
            for name in ["projects", "agents"] {
                let file = dir.join(format!("{name}.json"));
                if !file.try_exists()? {
                    continue;
                }
                let value: serde_json::Value = serde_json::from_slice(&std::fs::read(file)?)?;
                if name == "projects" {
                    for root in serde_json::from_value::<Vec<String>>(value)? {
                        db.run(Operation::AddProject { root }).await?;
                    }
                } else {
                    for (id, agent) in value.as_object().ok_or("Invalid agent manifest")? {
                        db.run(Operation::SaveAgent {
                            id: id.clone(),
                            agent: agent.clone(),
                        })
                        .await?;
                    }
                }
            }
            db.run(Operation::MarkImported {
                source: "legacy-files".into(),
            })
            .await?;
        }
        Some(db)
    } else {
        None
    };

    // routes() registers the initial workspace and can start scheduled work.
    // Never use the install directory or an arbitrary shortcut's working directory.
    let requested = paths.workspace.clone();
    let (workspace, startup) = if require_project {
        let db = storage
            .as_ref()
            .ok_or("--require-project needs a profile")?;
        let Some(project) = runtime::startup_project(db, requested).await? else {
            announce(&LaunchEvent::ChooseProject)?;
            return Ok(());
        };
        project
    } else {
        let dir = match (requested, storage.as_ref()) {
            // Standalone and source launches also register their explicit
            // workspace. Reuse a saved UNC key before creating any rows.
            (Some(dir), Some(db))
                if !maintenance
                    && matches!(dir.components().next(),
                        Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::UNC(..) | std::path::Prefix::VerbatimUNC(..))
                    ) =>
            {
                runtime::startup_project(db, Some(dir))
                    .await?
                    .ok_or("This network project folder is unavailable.")?
                    .0
            }
            (Some(dir), _) => dir,
            (None, _) => std::env::current_dir()?,
        };
        (
            dir,
            runtime::Startup::Source {
                connect: desktop && std::env::var("TUKI_AUTO_CONNECT").as_deref() != Ok("0"),
            },
        )
    };
    let remote =
        if maintenance {
            None
        } else {
            match runtime::PhoneEndpoint::configured(data).await {
                Ok(endpoint) => endpoint,
                Err(reason) if desktop => {
                    announce(&LaunchEvent::PhoneUnavailable { reason })?;
                    None
                }
                Err(reason) => return Err(match reason {
                    PhoneFailure::InvalidOrigin => {
                        "Set TUKI_REMOTE_ORIGIN to an exact HTTPS origin without a trailing slash."
                    }
                    PhoneFailure::InvalidPort => {
                        "Set TUKI_REMOTE_PORT to a dedicated loopback port."
                    }
                    PhoneFailure::PortBusy => "The phone port is in use.",
                    PhoneFailure::Unavailable => {
                        "Cannot start phone access. Check the saved devices and port."
                    }
                }
                .into()),
            }
        };
    tracing::info!(%addr, "listening");

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let browser = Browser::new(launch.browser_host);
    let state = Arc::new(AppState {
        jobs: Default::default(),
        storage: storage.clone(),
        client: storage.as_ref().map(|_| (origin.clone(), public.clone())),
        token: launch.token,
        workspace,
        claude: launch.claude,
        codex: launch.codex,
        agents_file: launch.agents_file,
        proxy_chains: launch.proxy_chains,
        mcp_url,
        tools: Arc::default(),
        browser: browser.clone(),
        renderer_origin: launch.renderer_origin,
        shutdown: shutdown_rx,
    });
    let mut app = if maintenance {
        axum::Router::new().route("/health", axum::routing::get(|| async { "ok" }))
    } else {
        routes(state.clone())
    };
    let mut phone_server = None;
    let mut remote_port = None;
    if let Some(store) = storage {
        let clients = runtime::routes(
            state.clone(),
            store,
            origin,
            public.clone(),
            (!maintenance).then_some(startup),
            remote,
            |completed, total| {
                if desktop {
                    let _ = announce(&LaunchEvent::Restoring {
                        completed: completed as u32,
                        total: total as u32,
                    });
                }
            },
        )
        .await?;
        app = app.merge(clients.local);
        if addr.ip().is_loopback() {
            app = app.merge(clients.admin);
        }
        if let Some((listener, router)) = clients.remote {
            remote_port = Some(listener.local_addr()?.port());
            let mut stop = state.shutdown.clone();
            phone_server = Some(tokio::spawn(async move {
                axum::serve(listener, router)
                    .with_graceful_shutdown(async move {
                        let _ = stop.wait_for(|stop| *stop).await;
                    })
                    .await
            }));
        }
    }
    let shutdown = shutdown_signal(exit_on_stdin_eof, standalone)?;
    if let Some(dir) = data {
        let descriptor = dir.join("running.json");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let description = tuki_protocol::RunningServer {
            pid: std::process::id(),
            port: addr.port(),
            token: state.token.clone().ok_or("Missing profile credential")?,
            remote_port,
            launcher_pid: std::env::var("TUKI_LAUNCHER_PID")
                .ok()
                .and_then(|s| s.parse().ok()),
            client_token: public,
            server_version: tuki_server::SERVER_VERSION.into(),
            protocol_version: PROTOCOL_VERSION,
        };
        options
            .open(descriptor)?
            .write_all(&serde_json::to_vec(&description)?)?;
    }
    drop(state);
    if standalone {
        standalone::ready(data.ok_or("Missing profile")?, addr.port(), false)?;
    } else {
        announce(&LaunchEvent::Listening { port: addr.port() })?;
    }
    let signal = shutdown_tx.clone();
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown.await;
            tracing::info!("shutting down");
            let _ = signal.send(true);
            // Stop Chromium now: the desktop app kills this process a few seconds
            // after asking it to exit, and a killed server would orphan the browser.
            browser.shutdown().await;
        })
        .await?;
    if let Some(task) = phone_server {
        task.await??;
    }
    // Axum no longer tracks upgraded WebSockets. Each holds a receiver until its
    // agent has closed, so wait for those too before dropping the Tokio runtime.
    shutdown_tx.closed().await;
    if let Some(dir) = data {
        let _ = std::fs::remove_file(dir.join("running.json"));
    }
    drop(lock);
    Ok(())
}

struct Launch {
    host: IpAddr,
    port: u16,
    token: Option<String>,
    public: String,
    claude: Option<Vec<String>>,
    codex: Option<Vec<String>>,
    browser_host: BrowserHost,
    renderer_origin: Option<String>,
    agents_file: Option<PathBuf>,
    proxy_chains: ProxyChains,
}

fn proxies() -> Result<ProxyChains, Box<dyn Error + Send + Sync>> {
    let proxy_chains = std::env::var_os("TUKI_ACP_PROXY_CHAINS")
        .map(PathBuf::from)
        .as_deref()
        .map(ProxyChains::load)
        .transpose()?
        .unwrap_or_default();
    Ok(proxy_chains)
}

fn from_env(
    agent_command: Vec<String>,
    profile: bool,
) -> Result<Launch, Box<dyn Error + Send + Sync>> {
    let host: IpAddr = std::env::var("TUKI_HOST")
        .unwrap_or_else(|_| "127.0.0.1".into())
        .parse()?;
    let port = std::env::var("TUKI_PORT")
        .unwrap_or_else(|_| "0".into())
        .parse()?;
    let token = std::env::var("TUKI_TOKEN").ok().filter(|t| !t.is_empty());
    let codex = std::env::var("TUKI_CODEX_COMMAND")
        .ok()
        .map(|value| serde_json::from_str::<Vec<String>>(&value))
        .transpose()?;
    if codex
        .as_ref()
        .is_some_and(|cmd| cmd.first().is_none_or(String::is_empty))
    {
        return Err("TUKI_CODEX_COMMAND needs an executable".into());
    }
    let browser_host = match std::env::var("TUKI_BROWSER_HOST").as_deref() {
        Ok("desktop") => BrowserHost::Desktop,
        Ok("headless") | Err(_) => BrowserHost::Headless,
        Ok(other) => return Err(format!("unknown TUKI_BROWSER_HOST {other:?}").into()),
    };
    let renderer_origin = std::env::var("TUKI_RENDERER_ORIGIN").ok();
    let claude = (!agent_command.is_empty()).then_some(agent_command);
    let agents_file = std::env::var_os("TUKI_AGENTS_FILE").map(PathBuf::from);
    let public = std::env::var("TUKI_CLIENT_TOKEN")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let configured = profile || claude.is_some() || codex.is_some() || agents_file.is_some();
    if !configured {
        tracing::warn!("no adapter configured; prompts will be rejected");
    }

    if token.is_none() {
        if configured {
            return Err("Set TUKI_TOKEN before enabling an agent adapter.".into());
        }
        if !host.is_loopback() {
            return Err("TUKI_TOKEN is required when TUKI_HOST is not a loopback address".into());
        }
        tracing::warn!("TUKI_TOKEN is not set; any local process can connect");
    }

    if profile && !host.is_loopback() {
        return Err("Shared clients require loopback".into());
    }
    Ok(Launch {
        host,
        port,
        token,
        public,
        claude,
        codex,
        browser_host,
        renderer_origin,
        agents_file,
        proxy_chains: proxies()?,
    })
}

fn announce(event: &LaunchEvent) -> std::io::Result<()> {
    let mut stdout = std::io::stdout().lock();
    serde_json::to_writer(&mut stdout, event)?;
    stdout.write_all(b"\n")?;
    stdout.flush()
}

/// Stop on Ctrl+C, EOF from the owning launcher, or SIGTERM in standalone mode.
fn shutdown_signal(
    watch_stdin: bool,
    _standalone: bool,
) -> std::io::Result<impl Future<Output = ()>> {
    // Tokio keeps intercepting SIGTERM after the listener is dropped. Electron
    // needs the default action if shutdown stalls after EOF.
    #[cfg(unix)]
    let terminate = _standalone
        .then(|| tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()))
        .transpose()?;
    let termination = async move {
        #[cfg(unix)]
        if let Some(mut signal) = terminate {
            return signal.recv().await;
        }
        std::future::pending::<Option<()>>().await
    };
    let stdin_closed = async move {
        if !watch_stdin {
            return std::future::pending().await;
        }
        // Tokio waits for a blocking stdin read at runtime shutdown. A signal
        // must let the process exit even if the parent keeps the pipe open.
        let (done, closed) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
            let _ = done.send(());
        });
        let _ = closed.await;
    };
    Ok(async move {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = termination => {}
            () = stdin_closed => {}
        }
    })
}

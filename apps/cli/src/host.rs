use super::{
    VERSION, display,
    network::{Options, Remote},
    update,
};
use anyhow::{Context, Result, bail, ensure};
use reqwest::{Client, redirect::Policy};
use serde_json::{Value, json};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::{Child, Command},
    time::timeout,
};
use tuki_protocol::{
    LaunchEvent, PROTOCOL_VERSION, PhoneAction, RunningServer, RunningWebHost, WebHostReady,
    WorkspaceCommand as Cmd,
};

pub fn client() -> Result<Client> {
    Ok(Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(8))
        .build()?)
}

pub struct Server {
    pub profile: PathBuf,
    info: RunningServer,
    browser: Option<u16>,
    phone_unavailable: bool,
    client: Client,
}

#[derive(Debug, serde::Deserialize, serde::Serialize)]
struct RejectedCommand {
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
}

impl std::fmt::Display for RejectedCommand {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.error.is_empty() {
            formatter.write_str(&super::clean(
                self.code.as_deref().unwrap_or("Host command rejected."),
            ))
        } else {
            formatter.write_str(&self.error)
        }
    }
}

pub(super) fn machine_error(error: &anyhow::Error) -> Value {
    match error.downcast_ref::<RejectedCommand>() {
        Some(failure) => json!(failure),
        None => json!({"error":format!("{error:#}")}),
    }
}

#[test]
fn rejection_keeps_unknown_codes_and_legacy_errors() {
    for payload in [
        json!({"error":"","code":"futureFailure"}),
        json!({"error":"Unavailable","code":"futureFailure"}),
        json!({"error":"Unavailable"}),
    ] {
        let rejected: RejectedCommand = serde_json::from_value(payload.clone()).unwrap();
        assert_eq!(machine_error(&anyhow::Error::msg(rejected)), payload);
    }
    let rejection: RejectedCommand =
        serde_json::from_value(json!({"error":"","code":"futureFailure"})).unwrap();
    assert_eq!(rejection.code.as_deref(), Some("futureFailure"));
    assert_eq!(rejection.to_string(), "futureFailure");
    let legacy: RejectedCommand = serde_json::from_value(json!({"error":"Unavailable"})).unwrap();
    assert_eq!(legacy.to_string(), "Unavailable");
}

fn inactive(dir: &Path, reason: &str) -> anyhow::Error {
    let status = super::service::run(super::service::Action::Status, dir).ok();
    anyhow::anyhow!("{}", inactive_message(reason, status.as_ref()))
}

fn inactive_message(reason: &str, status: Option<&Value>) -> String {
    match status {
        Some(s) if s["installed"] == true && s["running"] == false => {
            "The service is stopped. Run tuki service start.".into()
        }
        Some(s) if s["installed"] == true => {
            "The service is running but the server is not ready. Try tuki status again.".into()
        }
        _ => format!("{reason} Run tuki serve first."),
    }
}

#[test]
fn stopped_service_points_to_its_start_command() {
    let status = json!({"installed":true, "running":false});
    assert_eq!(
        inactive_message("No active server.", Some(&status)),
        "The service is stopped. Run tuki service start."
    );
    assert_eq!(
        inactive_message("No active server.", None),
        "No active server. Run tuki serve first."
    );
}

fn live_processes(ids: &[u32]) -> bool {
    if ids.contains(&0) {
        return false;
    }
    let Ok(mut system) = System::new() else {
        return false;
    };
    let pids: Vec<_> = ids.iter().copied().map(Pid::from_u32).collect();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&pids),
        false,
        ProcessRefreshKind::nothing().without_tasks(),
    );
    pids.iter().all(|pid| system.process(*pid).is_some())
}

async fn browser_host(dir: &Path, api: &RunningServer, client: &Client) -> Option<RunningWebHost> {
    let web: RunningWebHost = serde_json::from_slice(&fs::read(dir.join("web.json")).ok()?).ok()?;
    let port = web.ready.port;
    if !web.belongs_to(api.pid, api.port, api.launcher_pid)
        || !live_processes(&[web.pid, web.launcher_pid.unwrap_or(api.pid)])
    {
        return None;
    }
    let reply = client
        .head(format!("http://127.0.0.1:{port}/"))
        .timeout(Duration::from_millis(1500))
        .send()
        .await
        .ok()?;
    let headers = reply.headers();
    if !reply.status().is_success()
        || !web.matches_listener(
            headers.get_all("x-tuki-host").iter().map(|h| h.as_bytes()),
            headers
                .get_all("x-tuki-instance")
                .iter()
                .map(|h| h.as_bytes()),
        )
    {
        return None;
    }
    Some(web)
}

impl Server {
    pub async fn connect(dir: &Path) -> Result<Self> {
        let server = Self::discover(dir).await?;
        super::network::check_published(dir)?;
        Ok(server)
    }

    async fn discover(dir: &Path) -> Result<Self> {
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(dir.join("server.lock"))
            .map_err(|error| match error.kind() {
                io::ErrorKind::NotFound => inactive(dir, "No active profile."),
                _ => anyhow::Error::new(error).context("Cannot open the profile lock"),
            })?;
        match lock.try_lock() {
            Ok(()) => {
                drop(lock);
                return Err(inactive(dir, "No active server."));
            }
            Err(fs::TryLockError::WouldBlock) => {}
            Err(fs::TryLockError::Error(error)) => return Err(error.into()),
        }
        let info: RunningServer = serde_json::from_slice(
            &fs::read(dir.join("running.json")).context("Server is starting. Try again.")?,
        )?;
        ensure!(
            info.protocol_version == PROTOCOL_VERSION && info.server_version == VERSION,
            "Server version mismatch. Use a matching CLI or restart the host."
        );
        ensure!(
            info.port != 0 && !info.token.is_empty() && live_processes(&[info.pid]),
            "Invalid server descriptor."
        );
        let client = client()?;
        let health = client
            .get(format!("http://127.0.0.1:{}/health", info.port))
            .send()
            .await?;
        ensure!(
            health.status().is_success() && health.text().await? == "ok",
            "Server unavailable."
        );
        let web = browser_host(dir, &info, &client).await;
        let browser = web.as_ref().map(|host| host.ready.port);
        let phone_unavailable = web.map_or(
            info.launcher_pid.is_some() && info.remote_port.is_some(),
            |host| host.ready.phone_unavailable,
        );
        Ok(Self {
            profile: dir.to_owned(),
            info,
            browser,
            phone_unavailable,
            client,
        })
    }

    pub async fn request(&self, command: Cmd) -> Result<Value> {
        let mut request = self
            .client
            .post(format!("http://127.0.0.1:{}/admin", self.info.port))
            .bearer_auth(&self.info.token)
            .json(&command);
        // Linking and unlinking can wait for both a connection and a reply.
        if matches!(command, Cmd::Hosts { .. }) {
            request = request.timeout(Duration::from_secs(35));
        }
        let response = request.send().await?;
        let status = response.status();
        if status.as_u16() == 409 {
            let rejection: RejectedCommand = response
                .json()
                .await
                .context("Invalid host administration error.")?;
            return Err(anyhow::Error::msg(rejection));
        }
        ensure!(
            status.is_success(),
            "Host administration unavailable ({status}). Restart with a matching server."
        );
        Ok(response.json().await?)
    }

    pub async fn devices(&self, action: PhoneAction) -> Result<Value> {
        if self.phone_unavailable
            && matches!(
                action,
                PhoneAction::Pair | PhoneAction::PairWorkspace { .. }
            )
        {
            bail!("Phone access is offline. Check the web host and phone port.");
        }
        self.request(Cmd::Phones { action }).await
    }

    pub async fn status(&self) -> Result<Value> {
        let mut status = json!({"serverVersion":self.info.server_version,"pid":self.info.pid,
            "browser":self.browser.is_some(),"origin":null,"pairedDevices":null});
        match self.devices(PhoneAction::List).await {
            Ok(devices) => {
                let saved = devices["devices"]
                    .as_array()
                    .context("Invalid saved device list.")?;
                if self.phone_unavailable {
                    status["warning"] =
                        json!("Phone access is offline. Check the web host and phone port.");
                } else {
                    status["origin"] = devices["origin"].clone();
                }
                status["pairedDevices"] = json!(saved.len());
            }
            // The local-only device list reads the saved registry on demand.
            // Keep the workspace available without exposing database errors.
            Err(err) if self.info.remote_port.is_none() && err.is::<RejectedCommand>() => {
                status["warning"] = json!(
                    "Cannot read saved devices. Check the device database before enabling remote access."
                );
            }
            Err(err) => return Err(err),
        }
        Ok(status)
    }

    fn open(&self) -> Result<()> {
        let port = self
            .browser
            .context("No web host. Start the profile with tuki serve.")?;
        open::that_detached(format!("http://127.0.0.1:{port}/"))
            .map_err(|_| anyhow::anyhow!("Cannot open the local browser."))?;
        Ok(())
    }
}

pub fn npm() -> Result<(PathBuf, PathBuf)> {
    let node = Runtime::find()?.node;
    let dir = node.parent().unwrap();
    let mut npm = dir.join("node_modules/npm/bin/npm-cli.js");
    if !npm.is_file() && cfg!(unix) {
        npm = dir.join("../lib/node_modules/npm/bin/npm-cli.js");
    }
    ensure!(npm.is_file(), "npm is missing from this runtime.");
    Ok((node, npm))
}

struct Runtime {
    node: PathBuf,
    binary: PathBuf,
    web: PathBuf,
}

impl Runtime {
    fn find() -> Result<Self> {
        let exe = env::current_exe()?;
        let root = exe.parent().context("Missing install directory")?;
        let suffix = env::consts::EXE_SUFFIX;
        // The bundled command shares desktop's runtime, without a standalone updater.
        let desktop = root.ends_with("bin") && root.join("../app-update.yml").is_file();
        let runtime = if desktop || root.join("tuki-cli.json").is_file() {
            let root = if desktop {
                root.parent().context("Missing desktop resources")?
            } else {
                root
            };
            Self {
                node: root.join(format!("runtime/node{suffix}")),
                binary: root.join(format!("server/tuki-server{suffix}")),
                web: root.join("web/host.ts"),
            }
        } else {
            ensure!(cfg!(debug_assertions), "Incomplete CLI bundle.");
            let node = env::split_paths(&env::var_os("PATH").unwrap_or_default())
                .filter(|path| path.is_absolute())
                .map(|path| path.join(format!("node{suffix}")))
                .find(|p| p.is_file())
                .context("Node.js is missing")?;
            Self {
                node,
                binary: env::var_os("TUKI_SERVER_BIN")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| root.join(format!("tuki-server{suffix}"))),
                web: Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/host.ts"),
            }
        };
        ensure!(
            runtime.node.is_file() && runtime.binary.is_absolute() && runtime.binary.is_file(),
            "Missing server or Node runtime."
        );
        Ok(runtime)
    }
}

pub async fn doctor(dir: &Path) -> Result<Value> {
    let runtime = Runtime::find()?;
    let browser_libraries = if cfg!(target_os = "linux") {
        let check = Command::new(&runtime.binary)
            .arg("--check-browser-libraries")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output();
        match timeout(Duration::from_secs(5), check).await {
            Ok(Ok(out)) if out.status.success() => {
                Some(String::from_utf8_lossy(&out.stdout).trim().to_owned())
            }
            _ => Some("Could not check browser libraries.".to_owned()),
        }
    } else {
        None
    };
    let remote = Options::default().configured(dir)?.resolve().await?;
    let server = match Server::connect(dir).await {
        Ok(server) => server.status().await?,
        Err(err) => json!({"detail":err.to_string()}),
    };
    Ok(
        json!({"version":VERSION,"runtime":true,"web":runtime.web.is_file() && runtime.web.with_file_name("dist").join("index.html").is_file(),
        "browserLibraries":browser_libraries,"configuredOrigin":remote.map(|r|r.origin),"profile":dir,"server":server}),
    )
}

pub struct Host {
    pub server: Server,
    api: Child,
    web: Option<Child>,
    proxy: Option<Child>,
}

async fn launch(mut command: Command) -> Result<(Child, String)> {
    let mut child = command
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let line = timeout(Duration::from_secs(30), lines.next_line())
        .await
        .context("Timed out starting the host.")??
        .context("Host exited before it was ready.")?;
    Ok((child, line))
}

impl Host {
    /// Setup runs without network options or a browser.
    pub async fn start(dir: &Path, options: Option<&Options>) -> Result<Self> {
        let remote = match options {
            Some(options) => options.resolve().await?,
            None => None,
        };
        let runtime = Runtime::find()?;
        let _publication = remote
            .as_ref()
            .map(|r| r.begin_publication(dir))
            .transpose()?;
        let path = env::join_paths(
            std::iter::once(runtime.node.parent().unwrap().to_owned())
                .chain(env::split_paths(&env::var_os("PATH").unwrap_or_default())),
        )?;
        let command = |exe: &Path| {
            let mut cmd = Command::new(exe);
            cmd.env("TUKI_DATA_DIR", dir)
                .env("PATH", &path)
                .env_remove("TUKI_REMOTE_ORIGIN")
                .env_remove("TUKI_REMOTE_PORT");
            cmd
        };
        let mut api = command(&runtime.binary);
        if dirs::config_dir().is_some_and(|base| {
            dir == base
                .join(tuki_protocol::PROFILE_VENDOR)
                .join(tuki_protocol::PROFILE_NAME)
        }) {
            api.env_remove("TUKI_DATA_DIR");
        }
        api.args(["--standalone", "--exit-on-stdin-eof"])
            .env("TUKI_LAUNCHER_PID", std::process::id().to_string());
        if options.is_none() {
            api.arg("--maintenance");
        }
        if options.is_none_or(|options| options.local) {
            api.env_remove("TUKI_LINKED_HOSTS");
        }
        if let Some(r) = &remote {
            api.env("TUKI_REMOTE_ORIGIN", &r.origin)
                .env("TUKI_REMOTE_PORT", "auto");
        }
        let (api, line) = launch(api).await?;
        let LaunchEvent::Standalone { port, attached, .. } = serde_json::from_str(&line)? else {
            bail!("Unexpected API response.")
        };
        ensure!(
            !attached,
            "This profile is already running. Use tuki status or stop its owner before changing settings."
        );
        let mut host = Self {
            server: Server::discover(dir).await?,
            api,
            web: None,
            proxy: None,
        };
        ensure!(
            host.api.id() == Some(host.server.info.pid)
                && host.server.info.port == port
                && host.server.info.launcher_pid == Some(std::process::id()),
            "Server ownership changed."
        );
        if options.is_some() {
            let result = host
                .start_web(&runtime, command(&runtime.node), remote)
                .await;
            if let Err(e) = result {
                host.stop().await;
                return Err(e);
            }
        }
        Ok(host)
    }

    async fn start_web(
        &mut self,
        runtime: &Runtime,
        mut command: Command,
        remote: Option<Remote>,
    ) -> Result<()> {
        if let Some(r) = &remote {
            r.check_port().await?;
        }
        command
            .arg(&runtime.web)
            .arg(self.server.info.port.to_string());
        if let Some(r) = &remote {
            ensure!(
                self.server.info.remote_port.is_some_and(|p| p != r.port),
                "Cannot reserve the paired listener."
            );
            command.env("TUKI_REMOTE_PORT", r.port.to_string());
        }
        let (web, line) = launch(command).await?;
        let pid = web.id().context("Web host exited.")?;
        self.web = Some(web);
        let event: WebHostReady = serde_json::from_str(&line)?;
        let active = browser_host(&self.server.profile, &self.server.info, &self.server.client)
            .await
            .context("Cannot verify the web host.")?;
        ensure!(
            active.pid == pid && active.ready == event,
            "Web host ownership changed."
        );
        ensure!(!event.phone_unavailable, "Phone access is offline.");
        self.server.browser = Some(event.port);
        self.server.phone_unavailable = event.phone_unavailable;
        if let Some(r) = remote {
            self.proxy = r.publish(pid).await?;
        }
        Ok(())
    }

    pub async fn stop(&mut self) {
        for child in self
            .proxy
            .iter_mut()
            .chain(&mut self.web)
            .chain(std::iter::once(&mut self.api))
        {
            drop(child.stdin.take());
            if timeout(Duration::from_secs(12), child.wait())
                .await
                .is_err()
            {
                let _ = child.kill().await;
            }
        }
    }
}

async fn stop_signal() -> Result<()> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate())?;
        tokio::select! { result=tokio::signal::ctrl_c()=>result?, _=term.recv()=>() }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await?;
    Ok(())
}

pub async fn supervisor_closed() {
    // Blocking stdin reads must not hold up runtime shutdown on Ctrl+C.
    let (send, receive) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        let _ = send.send(());
    });
    let _ = receive.await;
}

async fn proxy_exited(proxy: &mut Option<Child>) {
    match proxy {
        Some(proxy) => {
            let _ = proxy.wait().await;
        }
        None => std::future::pending().await,
    }
}

pub async fn run(dir: &Path, options: Options, open: bool, machine: bool) -> Result<()> {
    let _lock = update::running_lock()?;
    let supervised = options.exit_on_stdin_eof;
    if open && let Ok(server) = Server::connect(dir).await {
        server.open()?;
        display(super::Output::Status, &server.status().await?, machine)?;
        return Ok(());
    }
    let options = options.configured(dir)?;
    let mut host = Host::start(dir, Some(&options)).await?;
    let web = host.web.as_mut().context("Missing web host")?;
    // Child::wait closes stdin when polled. Keep all supervisor pipes alive until shutdown.
    let inputs = (
        host.api.stdin.take(),
        web.stdin.take(),
        host.proxy.as_mut().and_then(|proxy| proxy.stdin.take()),
    );
    let result = async {
        if open {
            host.server.open()?;
        }
        display(super::Output::Status, &host.server.status().await?, machine)?;
        tokio::select! {
            result = stop_signal() => result,
            _ = supervisor_closed(), if supervised => Ok(()),
            _ = host.api.wait() => bail!("API stopped."),
            _ = web.wait() => bail!("Web host stopped."),
            _ = proxy_exited(&mut host.proxy) => bail!("Tailscale Serve stopped."),
        }
    }
    .await;
    drop(inputs);
    host.stop().await;
    result
}

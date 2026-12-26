use crate::ask;
use anyhow::{Context, Result, bail, ensure};
use clap::Args;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, path::Path, process::Stdio, time::Duration};
use tokio::{
    process::{Child, Command},
    time::timeout,
};

const SETTINGS: &str = "host.json";
const PUBLISHING: &str = "publishing.lock";
const PORT: u16 = 39141;

#[derive(Args, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct Options {
    /// Stop when a supervising process closes stdin.
    #[serde(skip)]
    #[arg(long)]
    pub exit_on_stdin_eof: bool,
    /// Disable the saved remote configuration for this run.
    #[arg(long, conflicts_with_all=["lan","tailscale"])]
    pub(super) local: bool,
    /// Use your own private HTTPS reverse proxy with WebSocket support.
    #[arg(long, requires = "origin", conflicts_with = "tailscale")]
    lan: bool,
    /// Exact trusted HTTPS origin, without a path or trailing slash.
    #[arg(long, requires = "lan")]
    origin: Option<String>,
    /// Share privately through the installed Tailscale Serve CLI.
    #[arg(long)]
    tailscale: bool,
    /// HTTPS port on the tailnet (default 8443).
    #[arg(long, requires = "tailscale")]
    https_port: Option<u16>,
    /// Dedicated loopback port for the private proxy (default 39141).
    #[arg(long, requires = "lan")]
    port: Option<u16>,
}

pub struct Remote {
    pub origin: String,
    pub port: u16,
    https: Option<u16>,
}

fn validate_origin(origin: &str) -> Result<()> {
    let url = reqwest::Url::parse(origin).context("Use an exact private HTTPS origin")?;
    ensure!(
        url.scheme() == "https"
            && url.origin().ascii_serialization() == origin
            && origin != "https://localhost",
        "Use an exact private HTTPS origin without a path, credentials or trailing slash."
    );
    Ok(())
}

impl Options {
    pub fn configured(self, dir: &Path) -> Result<Self> {
        if self.local || self.lan || self.tailscale {
            return Ok(self);
        }
        match fs::read(dir.join(SETTINGS)) {
            Ok(bytes) => {
                Ok(serde_json::from_slice(&bytes).context("Invalid host.json. Run tuki setup.")?)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(self),
            Err(e) => Err(e.into()),
        }
    }

    pub fn save(&self, dir: &Path) -> Result<()> {
        fs::create_dir_all(dir)?;
        let file = dir.join(format!("host-{}.tmp", uuid::Uuid::new_v4()));
        fs::write(&file, serde_json::to_vec_pretty(self)?)?;
        fs::rename(file, dir.join(SETTINGS))?;
        Ok(())
    }

    pub async fn resolve(&self) -> Result<Option<Remote>> {
        ensure!(
            !self.lan || !self.tailscale,
            "Choose a single private HTTPS origin."
        );
        ensure!(
            !self.local || (!self.lan && !self.tailscale),
            "Conflicting host settings."
        );
        if self.tailscale {
            let port = self.https_port.unwrap_or(8443);
            ensure!(port > 0, "Use a nonzero Tailscale HTTPS port.");
            let status = tailscale(&["status", "--json"]).await?;
            let origin = tailnet_origin(&status, port)?;
            return Ok(Some(Remote {
                origin,
                port: PORT,
                https: Some(port),
            }));
        }
        if self.lan {
            let origin = self
                .origin
                .as_deref()
                .context("Supply --origin with --lan.")?;
            validate_origin(origin)?;
            let port = self.port.unwrap_or(PORT);
            ensure!(port > 0, "Use a nonzero private proxy port.");
            return Ok(Some(Remote {
                origin: origin.into(),
                port,
                https: None,
            }));
        }
        Ok(None)
    }
}

pub fn prompt() -> Result<Options> {
    let mut settings = Options::default();
    match ask("Remote access [local/tailscale/lan] (local):")?.as_str() {
        "local" | "" => (),
        "tailscale" => settings.tailscale = true,
        "lan" => {
            let origin = ask("Exact private HTTPS origin forwarding to 127.0.0.1:39141:")?;
            validate_origin(&origin)?;
            settings.lan = true;
            settings.origin = Some(origin);
        }
        _ => bail!("Choose local, tailscale or lan."),
    }
    Ok(settings)
}

async fn tailscale(args: &[&str]) -> Result<Value> {
    let output = timeout(
        Duration::from_secs(8),
        Command::new("tailscale")
            .args(args)
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .output(),
    )
    .await
    .context("Tailscale did not respond. Check that it is running.")?
    .context("Install Tailscale and ensure tailscale is on PATH.")?;
    ensure!(
        output.status.success(),
        "Check Tailscale sign-in and operator permissions."
    );
    Ok(serde_json::from_slice(&output.stdout)?)
}

fn tailnet_origin(status: &Value, port: u16) -> Result<String> {
    ensure!(
        status["BackendState"] == "Running",
        "Sign in to Tailscale on the host first."
    );
    let name = status["Self"]["DNSName"]
        .as_str()
        .context("Enable MagicDNS in Tailscale.")?
        .trim_end_matches('.');
    ensure!(
        name.contains('.')
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-'),
        "Missing Tailscale DNS name."
    );
    let origin = if port == 443 {
        format!("https://{name}")
    } else {
        format!("https://{name}:{port}")
    };
    validate_origin(&origin)?;
    Ok(origin)
}

fn check_free(config: &Value, port: u16) -> Result<()> {
    if config.is_null() {
        return Ok(());
    }
    ensure!(config.is_object(), "Cannot inspect Tailscale Serve.");
    let key_port = port.to_string();
    for key in ["TCP", "Web", "AllowFunnel", "Foreground"] {
        if config[key].is_null() {
            continue;
        }
        let map = config[key]
            .as_object()
            .context("Cannot inspect Tailscale Serve.")?;
        if key == "Foreground" {
            for session in map.values() {
                check_free(session, port)?;
            }
        } else {
            ensure!(
                !map.keys()
                    .any(|k| k.rsplit(':').next() == Some(key_port.as_str())),
                "Tailscale already uses this port. Choose another --https-port."
            );
        }
    }
    Ok(())
}

// SIGKILL and TerminateProcess skip destructors. A separate pipe reader
// sees EOF even then and closes just the Serve process it started.
async fn guard(mut command: Command) -> Result<()> {
    let mut child = command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .spawn()?;
    tokio::select! {
        _ = super::host::supervisor_closed() => child.kill().await?,
        _ = child.wait() => bail!("Tailscale Serve stopped."),
    }
    Ok(())
}

pub async fn serve_proxy(https: u16) -> Result<()> {
    use std::io::IsTerminal;
    ensure!(
        !std::io::stdin().is_terminal() && https > 0,
        "Use tuki serve --tailscale."
    );
    let mut command = Command::new("tailscale");
    command.args([
        "serve",
        &format!("--https={https}"),
        &format!("http://127.0.0.1:{PORT}"),
    ]);
    guard(command).await
}

// The API binds before Serve can verify HTTPS. Other CLI processes must not
// advertise that origin or issue invitations during this interval. The OS
// releases the lock on failed startup and abrupt exits too.
pub fn check_published(dir: &Path) -> Result<()> {
    match fs::File::open(dir.join(PUBLISHING)) {
        Ok(file) => file
            .try_lock_shared()
            .context("Tailscale HTTPS is starting. Try again."),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

impl Remote {
    pub fn begin_publication(&self, dir: &Path) -> Result<Option<fs::File>> {
        if self.https.is_none() {
            return Ok(None);
        }
        fs::create_dir_all(dir)?;
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join(PUBLISHING))?;
        file.try_lock()
            .context("Another host is starting Tailscale HTTPS.")?;
        Ok(Some(file))
    }

    pub async fn check_port(&self) -> Result<()> {
        let Some(https) = self.https else {
            return Ok(());
        };
        check_free(&tailscale(&["serve", "status", "--json"]).await?, https)
    }

    pub async fn publish(&self, web_pid: u32) -> Result<Option<Child>> {
        let Some(https) = self.https else {
            return Ok(None);
        };
        // Let the guard finish cleanup when the pipe closes, including on startup failure.
        let mut proxy = Command::new(std::env::current_exe()?)
            .args(["tailnet-proxy", &https.to_string()])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()?;
        let client = super::host::client()?;
        let ready = async {
            loop {
                ensure!(
                    proxy.try_wait()?.is_none(),
                    "Tailscale Serve exited. Check HTTPS and operator permissions."
                );
                if let Ok(reply) = client.head(&self.origin).send().await
                    && reply.status().is_success()
                    && reply
                        .headers()
                        .get("x-tuki-host")
                        .is_some_and(|id| id == web_pid.to_string().as_str())
                {
                    return Ok(Some(proxy));
                }
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
        };
        timeout(Duration::from_secs(45), ready).await.context(
            "Cannot verify Tailscale HTTPS. Enable certificates and check tailnet access.",
        )?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn other_processes_cannot_publish_an_unverified_origin() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let remote = Remote {
            origin: "https://desk.example".into(),
            port: PORT,
            https: Some(443),
        };
        let lock = remote.begin_publication(&dir).unwrap().unwrap();
        assert!(check_published(&dir).is_err());
        assert!(remote.begin_publication(&dir).is_err());
        #[cfg(unix)]
        lock.unlock().unwrap();
        drop(lock);
        check_published(&dir).unwrap();
        fs::remove_file(dir.join(PUBLISHING)).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn exact_private_origin() {
        for bad in [
            "http://router.example",
            "https://router.example/",
            "https://a@router.example",
            "https://localhost",
            "https://router.example?x",
        ] {
            assert!(validate_origin(bad).is_err());
        }
        validate_origin("https://host.example:8443").unwrap();
    }
    #[test]
    fn tailnet_origin_uses_the_signed_in_hosts_dns_name() {
        let mut status =
            serde_json::json!({"BackendState":"Running","Self":{"DNSName":"desk.example.ts.net."}});
        assert_eq!(
            tailnet_origin(&status, 8443).unwrap(),
            "https://desk.example.ts.net:8443"
        );
        assert_eq!(
            tailnet_origin(&status, 443).unwrap(),
            "https://desk.example.ts.net"
        );
        status["BackendState"] = "NeedsLogin".into();
        assert!(tailnet_origin(&status, 8443).is_err());
        status["BackendState"] = "Running".into();
        for bad in ["", "host", "host.example/path", "a.b@host.example"] {
            status["Self"]["DNSName"] = bad.into();
            assert!(tailnet_origin(&status, 8443).is_err());
        }
    }

    #[tokio::test]
    async fn local_overrides_saved_access_for_one_run() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let saved = Options {
            lan: true,
            origin: Some("https://desk.example".into()),
            port: Some(39443),
            ..Default::default()
        };
        saved.save(&dir).unwrap();
        let local = Options {
            local: true,
            ..Default::default()
        };
        assert!(
            local
                .configured(&dir)
                .unwrap()
                .resolve()
                .await
                .unwrap()
                .is_none()
        );
        let remote = Options::default()
            .configured(&dir)
            .unwrap()
            .resolve()
            .await
            .unwrap()
            .unwrap();
        assert_eq!(remote.port, 39443);
        assert_eq!(remote.origin, "https://desk.example");
        fs::remove_file(dir.join(SETTINGS)).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    // Use the test executable for each role. No machine Tailscale install or
    // network access is needed. The file lock stands in for the private route.
    #[tokio::test]
    async fn abrupt_launcher_exit_releases_the_foreground_route() {
        use std::{env, fs::File, time::Instant};
        let route = env::var_os("FIXTURE_ROUTE")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let launch = |role: &str| {
            let mut child = Command::new(env::current_exe().unwrap());
            child
                .args([
                    "--exact",
                    "network::tests::abrupt_launcher_exit_releases_the_foreground_route",
                ])
                .env("FIXTURE_ROLE", role)
                .env("FIXTURE_ROUTE", &route)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .kill_on_drop(true);
            child
        };
        match env::var("FIXTURE_ROLE").as_deref() {
            Ok("host") => {
                let _guard = launch("guard").spawn().unwrap();
                tokio::time::sleep(Duration::from_secs(20)).await;
            }
            Ok("guard") => guard(launch("proxy")).await.unwrap(),
            Ok("proxy") => {
                let lock = File::options().read(true).write(true).open(&route).unwrap();
                lock.try_lock().unwrap();
                tokio::time::sleep(Duration::from_secs(20)).await;
            }
            _ => {
                let owner = File::create_new(&route).unwrap();
                let wait = |held| {
                    let deadline = Instant::now() + Duration::from_secs(8);
                    loop {
                        let busy = match owner.try_lock() {
                            Ok(()) => {
                                owner.unlock().unwrap();
                                false
                            }
                            Err(fs::TryLockError::WouldBlock) => true,
                            Err(e) => panic!("{e}"),
                        };
                        if busy == held {
                            break;
                        }
                        assert!(Instant::now() < deadline, "expected route held = {held}");
                        std::thread::sleep(Duration::from_millis(25));
                    }
                };
                for _ in 0..2 {
                    let mut host = launch("host").spawn().unwrap();
                    wait(true);
                    host.kill().await.unwrap();
                    wait(false);
                }
                drop(owner);
                fs::remove_file(route).unwrap();
            }
        }
    }

    #[test]
    fn occupied_routes_are_never_overwritten() {
        // A fresh Tailscale install can serialize the absent Serve config as JSON null.
        check_free(&Value::Null, 8443).unwrap();
        check_free(&serde_json::json!({}), 8443).unwrap();
        assert!(check_free(&serde_json::json!("invalid"), 8443).is_err());
        assert!(check_free(&serde_json::json!({"TCP": []}), 8443).is_err());
        for config in [
            r#"{"TCP":{"8443":{}}}"#,
            r#"{"Foreground":{"other":{"Web":{"test.example:8443":{}}}}}"#,
            r#"{"AllowFunnel":{"test.example:8443":true}}"#,
        ] {
            let v = serde_json::from_str(config).unwrap();
            assert!(check_free(&v, 8443).is_err());
            check_free(&v, 443).unwrap();
        }
    }
}

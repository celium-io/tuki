//! Finds, downloads and launches the headless Chromium a standalone server uses.
//!
//! By default this is Chrome for Testing's `chrome-headless-shell`, pinned to one
//! version and downloaded once per host. `TUKI_BROWSER` selects any other
//! Chromium-based browser instead, such as Brave, Chrome or Edge.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use futures_util::{SinkExt as _, StreamExt as _};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt as _;
use tokio::process::{Child, Command};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

use super::cdp::Cdp;

/// The Chrome for Testing release downloaded when no browser is configured.
/// Update the hashes in `platform` and check the CDP calls when changing this.
const VERSION: &str = "159.0.8154.107";
/// The largest pinned archive is 126 MiB. Bound streamed downloads without a length.
const MAX_ARCHIVE: usize = 160 * 1024 * 1024;
/// How long Chromium may take to open its debugging endpoint.
const STARTUP: Duration = Duration::from_secs(30);

/// A running browser process. Dropping it stops the browser and deletes its profile.
pub struct Process {
    child: Child,
    profile: PathBuf,
}

impl Process {
    /// Stops the browser and deletes its profile before returning.
    pub async fn stop(mut self, cdp: &Cdp) {
        // A clean exit ends every Chromium process at once, so the profile unlocks
        // sooner than after killing only the main one.
        let _ = tokio::time::timeout(Duration::from_secs(2), async {
            let _ = cdp.call(None, "Browser.close", serde_json::json!({})).await;
            let _ = self.child.wait().await;
        })
        .await;
        let _ = self.child.kill().await;
        let profile = std::mem::take(&mut self.profile);
        for _ in 0..20 {
            if tokio::fs::remove_dir_all(&profile).await.is_ok() || !profile.exists() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
        let profile = std::mem::take(&mut self.profile);
        if profile.as_os_str().is_empty() {
            return;
        }
        // Windows keeps the profile locked until the process has exited.
        std::thread::spawn(move || {
            for _ in 0..20 {
                if std::fs::remove_dir_all(&profile).is_ok() || !profile.exists() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(250));
            }
        });
    }
}

/// Launches the configured or downloaded browser and connects to it.
pub async fn launch() -> Result<(Cdp, Process), String> {
    let (executable, custom) = match std::env::var_os("TUKI_BROWSER").filter(|v| !v.is_empty()) {
        Some(path) => (PathBuf::from(path), true),
        None => (headless_shell().await?, false),
    };
    let profile = std::env::temp_dir().join(format!(
        "tuki-browser-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&profile)
        .map_err(|e| format!("Could not create a browser profile: {e}"))?;
    let mut command = Command::new(&executable);
    command
        .arg("--remote-debugging-port=0")
        .arg(format!("--user-data-dir={}", profile.display()))
        .args([
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-sync",
            "--disable-default-apps",
            "--disable-features=Translate,MediaRouter,OptimizationHints",
            "--password-store=basic",
            "--use-mock-keychain",
            "--mute-audio",
            // Without a console, Windows Chromium logs to a file in the profile, and a
            // child process exiting late recreates it after the profile is deleted.
            "--enable-logging=stderr",
        ]);
    if custom {
        command.arg("--headless=new");
    }
    command
        .arg("about:blank")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let child = command
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", executable.display()))?;
    let process = Process { child, profile };
    let url = endpoint(&process.profile).await?;
    let config = WebSocketConfig::default()
        .max_message_size(Some(256 << 20))
        .max_frame_size(Some(256 << 20));
    let (socket, _) =
        tokio_tungstenite::connect_async_with_config(url.as_str(), Some(config), false)
            .await
            .map_err(|e| format!("Could not connect to the browser: {e}"))?;
    let (mut sink, mut stream) = socket.split();
    let (cdp, mut outgoing) = Cdp::new();
    tokio::spawn(async move {
        while let Some(text) = outgoing.recv().await {
            if sink.send(Message::text(text)).await.is_err() {
                break;
            }
        }
    });
    let reader = cdp.clone();
    tokio::spawn(async move {
        while let Some(Ok(message)) = stream.next().await {
            if let Message::Text(text) = message {
                reader.receive(&text);
            }
        }
        reader.close();
    });
    tracing::info!(browser = %executable.display(), "headless browser started");
    Ok((cdp, process))
}

/// Waits for Chromium to write the port and path of its DevTools endpoint.
async fn endpoint(profile: &Path) -> Result<String, String> {
    let file = profile.join("DevToolsActivePort");
    let deadline = tokio::time::Instant::now() + STARTUP;
    while tokio::time::Instant::now() < deadline {
        if let Ok(text) = tokio::fs::read_to_string(&file).await
            && let Some((port, path)) = text.split_once('\n')
            && let Ok(port) = port.trim().parse::<u16>()
            && path.trim().starts_with("/devtools/browser/")
        {
            return Ok(format!("ws://127.0.0.1:{port}{}", path.trim()));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("The browser did not start. Set TUKI_BROWSER to a Chromium-based browser if this keeps happening.".into())
}

/// SHA-256 (unpadded base64url) of each archive in the Chrome for Testing release manifest.
/// Compute from the Google Storage downloads after checking their MD5 metadata.
fn platform() -> Option<(&'static str, &'static str)> {
    Some(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => ("win64", "4L3q9rSpmeW4jlyglaOp8dk21n3vCvIXVVm4sxRLBgQ"),
        ("windows", "x86") => ("win32", "b3FhDGlr5gSbhTlxdd4wrVhQqPNh1524ajtjZhM5E7k"),
        ("macos", "aarch64") => ("mac-arm64", "mpws_1bJ_8BUYTlLYW-Hg-T6ePr8iyWnGfcyMFidzIk"),
        ("macos", "x86_64") => ("mac-x64", "9eLkK15vz1nBhCP7_uYXWVoQWDO1YyMLqJSQ-QKccvQ"),
        ("linux", "x86_64") => ("linux64", "HZ3DjoDla_Xikky4hLCigyNlfBDe8KYAZJyVtIokX60"),
        ("linux", "aarch64") => ("linux-arm64", "1-0w_UQUwNDb0F8rJQ90Gjz3iQXheFrXv6wbG1nGiac"),
        _ => return None,
    })
}

/// Returns the pinned headless shell, downloading it on first use.
async fn headless_shell() -> Result<PathBuf, String> {
    let (platform, sha256) = platform()
        .ok_or("No headless browser build exists for this platform. Set TUKI_BROWSER.")?;
    let root = dirs::data_local_dir()
        .ok_or("Could not find a data folder for the browser. Set TUKI_BROWSER.")?
        .join("tuki")
        .join("browser");
    let url = format!(
        "https://storage.googleapis.com/chrome-for-testing-public/{VERSION}/{platform}/chrome-headless-shell-{platform}.zip"
    );
    let name = if cfg!(windows) {
        "chrome-headless-shell.exe"
    } else {
        "chrome-headless-shell"
    };
    let relative = PathBuf::from(format!("chrome-headless-shell-{platform}")).join(name);
    install_shell(&root, &relative, &url, sha256)
        .await
        .map_err(|error| {
            format!("{error} Retry or set TUKI_BROWSER to an installed Chromium-based browser.")
        })
}

async fn install_shell(
    root: &Path,
    relative: &Path,
    url: &str,
    sha256: &str,
) -> Result<PathBuf, String> {
    // Earlier versions cached unverified archives by version alone.
    let install = root.join(sha256);
    let executable = install.join(relative);
    if executable.is_file() {
        return Ok(executable);
    }
    tracing::info!(%url, "downloading the headless browser");
    tokio::fs::create_dir_all(root)
        .await
        .map_err(|e| format!("Could not create {}: {e}", root.display()))?;
    let staging = root.join(format!(".download-{}", uuid::Uuid::new_v4()));
    let archive = staging.with_extension("zip");
    let result = async {
        download(url, &archive, sha256).await?;
        let (from, to) = (archive.clone(), staging.clone());
        tokio::task::spawn_blocking(move || extract(&from, &to))
            .await
            .map_err(|e| format!("Unpacking stopped: {e}"))??;
        if !staging.join(relative).is_file() {
            return Err("The browser download did not contain chrome-headless-shell.".into());
        }
        match std::fs::rename(&staging, &install) {
            Ok(()) => Ok(()),
            // Another server finished the same download first.
            Err(_) if executable.is_file() => Ok(()),
            Err(e) => Err(format!("Could not install the browser: {e}")),
        }
    }
    .await;
    let _ = tokio::fs::remove_file(&archive).await;
    let _ = tokio::fs::remove_dir_all(&staging).await;
    result?;
    Ok(executable)
}

async fn download(url: &str, path: &Path, sha256: &str) -> Result<(), String> {
    let failed = |e: &dyn std::fmt::Display| format!("Could not download the browser: {e}");
    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .read_timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| failed(&e))?
        .get(url)
        .send()
        .await
        .map_err(|e| failed(&e))?;
    if !response.status().is_success() {
        return Err(failed(&response.status()));
    }
    let mut file = tokio::fs::File::create_new(path)
        .await
        .map_err(|e| failed(&e))?;
    let mut hash = Sha256::new();
    let mut remaining = MAX_ARCHIVE;
    let mut body = response.bytes_stream();
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|e| failed(&e))?;
        remaining = remaining
            .checked_sub(chunk.len())
            .ok_or("The browser download is too large.")?;
        hash.update(&chunk);
        file.write_all(&chunk).await.map_err(|e| failed(&e))?;
    }
    file.flush().await.map_err(|e| failed(&e))?;
    if BASE64_URL_SAFE_NO_PAD.encode(hash.finalize()) != sha256 {
        return Err("The browser download failed SHA-256 verification.".into());
    }
    Ok(())
}

fn extract(archive: &Path, into: &Path) -> Result<(), String> {
    let file = std::fs::File::open(archive).map_err(|e| e.to_string())?;
    let mut zip =
        zip::ZipArchive::new(file).map_err(|e| format!("The browser download is damaged: {e}"))?;
    zip.extract(into)
        .map_err(|e| format!("Could not unpack the browser: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write as _};

    fn archive(name: &str) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"test shell").unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[tokio::test]
    async fn publishes_only_a_verified_shell_and_reuses_it_offline() {
        let relative = Path::new("shell/browser");
        let root = std::env::temp_dir().join(format!("shell-test-{}", uuid::Uuid::new_v4()));
        let legacy = root.join(VERSION).join(relative);
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        std::fs::write(&legacy, b"old unverified copy").unwrap();

        let valid = archive("shell/browser");
        let missing = archive("shell/other");
        let digest = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(&valid));
        let wrong_digest = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(&missing));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let app = axum::Router::new()
                .route("/shell", axum::routing::get(move || async { valid }))
                .route("/other", axum::routing::get(move || async { missing }));
            axum::serve(listener, app).await.unwrap();
        });

        for (endpoint, expected, error) in [
            ("offline", &digest, "404"),
            ("shell", &wrong_digest, "SHA-256"),
            ("other", &wrong_digest, "did not contain"),
        ] {
            let result =
                install_shell(&root, relative, &format!("{url}/{endpoint}"), expected).await;
            assert!(result.unwrap_err().contains(error), "expected {error}");
            assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);
            assert_eq!(std::fs::read(&legacy).unwrap(), b"old unverified copy");
        }

        let url = format!("{url}/shell");
        let installed = install_shell(&root, relative, &url, &digest).await.unwrap();
        server.abort();
        assert_eq!(std::fs::read(&installed).unwrap(), b"test shell");
        assert_eq!(
            install_shell(&root, relative, &url, &digest).await.unwrap(),
            installed
        );
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 2);
        std::fs::remove_dir_all(root).unwrap();
    }
}

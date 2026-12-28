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
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tuki_protocol::BrowserState;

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

// Only constant names from this list can reach a viewer. Never echo a loader line,
// executable path, or arbitrary text emitted by a configured browser.
const LIBRARIES: &[(&str, &str)] = &[
    ("libnspr4.so", "libnspr4"),
    ("libnss3.so", "libnss3"),
    ("libnssutil3.so", "libnss3"),
    ("libasound.so.2", "libasound2t64"),
    ("libatk-1.0.so.0", "libatk1.0-0t64"),
    ("libatk-bridge-2.0.so.0", "libatk-bridge2.0-0t64"),
    ("libatspi.so.0", "libatspi2.0-0t64"),
    ("libglib-2.0.so.0", "libglib2.0-0t64"),
    ("libgio-2.0.so.0", "libglib2.0-0t64"),
    ("libgobject-2.0.so.0", "libglib2.0-0t64"),
    ("libdbus-1.so.3", "libdbus-1-3"),
    ("libexpat.so.1", "libexpat1"),
    ("libgbm.so.1", "libgbm1"),
    ("libX11.so.6", "libx11-6"),
    ("libXcomposite.so.1", "libxcomposite1"),
    ("libXdamage.so.1", "libxdamage1"),
    ("libXext.so.6", "libxext6"),
    ("libXfixes.so.3", "libxfixes3"),
    ("libXrandr.so.2", "libxrandr2"),
    ("libxcb.so.1", "libxcb1"),
    ("libxkbcommon.so.0", "libxkbcommon0"),
];

fn missing_library(name: &str, package: &str) -> String {
    format!("The browser needs {name}. On Ubuntu 24.04 or newer, run sudo apt install {package}.")
}

const EARLY_EXIT: &str = "The browser exited before it was ready. Run tuki doctor or set TUKI_BROWSER to a Chromium-based browser.";

fn startup_error(output: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(output);
    if let Some((_, rest)) = text.split_once("error while loading shared libraries: ")
        && let Some((name, _)) = rest.split_once(": cannot open shared object file")
        && let Some((_, package)) = LIBRARIES.iter().find(|(lib, _)| *lib == name)
    {
        return Some(missing_library(name, package));
    }
    None
}

fn check_cache(cache: &str) -> String {
    let names: std::collections::HashSet<_> = cache
        .lines()
        .filter_map(|l| l.split_whitespace().next())
        .collect();
    let missing: Vec<_> = LIBRARIES
        .iter()
        .filter(|(lib, _)| !names.contains(lib))
        .collect();
    if missing.is_empty() {
        return "Required browser libraries found.".into();
    }
    let packages: std::collections::BTreeSet<_> =
        missing.iter().map(|(_, package)| *package).collect();
    format!(
        "Missing {}. On Ubuntu 24.04 or newer, run sudo apt install {}.",
        missing
            .iter()
            .map(|(lib, _)| *lib)
            .collect::<Vec<_>>()
            .join(", "),
        packages.into_iter().collect::<Vec<_>>().join(" ")
    )
}

/// Check the pinned shell's prerequisites without downloading or executing a browser.
pub fn dependency_check() -> String {
    if !cfg!(target_os = "linux") {
        return "Linux library check not applicable.".into();
    }
    match std::process::Command::new("/sbin/ldconfig")
        .arg("-p")
        .output()
    {
        Ok(output) if output.status.success() => {
            check_cache(&String::from_utf8_lossy(&output.stdout))
        }
        _ => "Could not check browser libraries with ldconfig.".into(),
    }
}

struct Startup<'a>(&'a watch::Sender<BrowserState>);
impl Startup<'_> {
    fn report(&self, message: String) {
        self.0.send_modify(|state| state.startup = Some(message));
    }
}
impl Drop for Startup<'_> {
    fn drop(&mut self) {
        self.0
            .send_if_modified(|state| state.startup.take().is_some());
    }
}

/// Launches the configured or downloaded browser and connects to it.
pub async fn launch(changes: &watch::Sender<BrowserState>) -> Result<(Cdp, Process), String> {
    let startup = Startup(changes);
    let (executable, custom) = match std::env::var_os("TUKI_BROWSER").filter(|v| !v.is_empty()) {
        Some(path) => (PathBuf::from(path), true),
        None => (headless_shell(&startup).await?, false),
    };
    startup.report("Starting browser…".into());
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
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let child = command.spawn().map_err(|e| {
        let _ = std::fs::remove_dir(&profile);
        format!(
            "Could not start the browser ({}). Check TUKI_BROWSER.",
            e.kind()
        )
    })?;
    let mut process = Process { child, profile };
    let url = wait_for_browser(&mut process.child, &process.profile).await?;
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

async fn wait_for_browser(child: &mut Child, profile: &Path) -> Result<String, String> {
    let mut stderr = child.stderr.take().expect("piped browser stderr");
    // Drain the pipe even after launch so a chatty child cannot block. Bound the
    // diagnostic prefix and the wait for inherited handles on early exit.
    let (send, diagnostic) = tokio::sync::oneshot::channel();
    let drain = tokio::spawn(async move {
        let mut reader = BufReader::new((&mut stderr).take(4096));
        let mut line = Vec::new();
        while let Ok(1..) = reader.read_until(b'\n', &mut line).await {
            if let Some(message) = startup_error(&line) {
                let _ = send.send(message);
                break;
            }
            line.clear();
        }
        drop(line);
        let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
    });
    tokio::select! {
        result = endpoint(profile) => result,
        _ = child.wait() => {
            let message = tokio::time::timeout(Duration::from_millis(250), diagnostic).await;
            drain.abort();
            Err(message.ok().and_then(Result::ok).unwrap_or_else(|| EARLY_EXIT.into()))
        }
    }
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
async fn headless_shell(startup: &Startup<'_>) -> Result<PathBuf, String> {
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
    install_shell(&root, &relative, &url, sha256, startup)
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
    startup: &Startup<'_>,
) -> Result<PathBuf, String> {
    // Earlier versions cached unverified archives by version alone.
    let install = root.join(sha256);
    let executable = install.join(relative);
    if executable.is_file() {
        return Ok(executable);
    }
    startup.report("Downloading browser…".into());
    tracing::info!(%url, "downloading the headless browser");
    tokio::fs::create_dir_all(root)
        .await
        .map_err(|e| format!("Could not create {}: {e}", root.display()))?;
    let staging = root.join(format!(".download-{}", uuid::Uuid::new_v4()));
    let archive = staging.with_extension("zip");
    let result = async {
        download(url, &archive, sha256, startup).await?;
        startup.report("Unpacking browser…".into());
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

async fn download(
    url: &str,
    path: &Path,
    sha256: &str,
    startup: &Startup<'_>,
) -> Result<(), String> {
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
    let total = response
        .content_length()
        .map(|size| format!(" of {} MiB", size.div_ceil(1 << 20)))
        .unwrap_or_default();
    let mut next = 1 << 20;
    let mut body = response.bytes_stream();
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|e| failed(&e))?;
        remaining = remaining
            .checked_sub(chunk.len())
            .ok_or("The browser download is too large.")?;
        let received = MAX_ARCHIVE - remaining;
        if received >= next {
            let amount = if total.is_empty() {
                format!("{} MiB", received >> 20)
            } else {
                format!("{}{total}", received >> 20)
            };
            startup.report(format!("Downloading browser… {amount}"));
            next = received + (4 << 20);
        }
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

    #[test]
    fn diagnostic_never_forwards_output() {
        let message = startup_error(
            b"/private/profile: error while loading shared libraries: libnspr4.so: cannot open shared object file: private",
        ).unwrap();
        assert!(message.contains("libnspr4.so") && message.contains("sudo apt install libnspr4"));
        assert!(!message.contains("private"));
        assert!(
            startup_error(
                b"error while loading shared libraries: private.so: cannot open shared object file"
            )
            .is_none()
        );
        let cache = LIBRARIES
            .iter()
            .map(|(lib, _)| format!("{lib} (libc6) => ignored"))
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(check_cache(&cache), "Required browser libraries found.");
        let missing = check_cache(&cache.replace("libnspr4.so", "private"));
        assert!(missing.contains("libnspr4.so") && missing.contains("install libnspr4"));
        assert!(!missing.contains("private"));
    }

    #[tokio::test]
    async fn early_exit_does_not_wait_for_the_port_file() {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .arg("--list")
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let empty = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let failure =
            tokio::time::timeout(Duration::from_secs(5), wait_for_browser(&mut child, &empty))
                .await
                .unwrap()
                .unwrap_err();
        assert!(failure.contains("exited before"));
    }

    #[tokio::test]
    async fn wrapper_warning_does_not_hide_a_missing_library() {
        let warning = "private wrapper warning";
        let loader = "private: error while loading shared libraries: libnspr4.so: cannot open shared object file: private";
        #[cfg(windows)]
        let mut wrapper = {
            let mut cmd = Command::new("cmd");
            cmd.args(["/d", "/c", &format!("(echo {warning}& echo {loader}) 1>&2")]);
            cmd
        };
        #[cfg(not(windows))]
        let mut wrapper = {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", &format!("echo '{warning}' >&2; echo '{loader}' >&2")]);
            cmd
        };
        let mut child = wrapper.stderr(Stdio::piped()).spawn().unwrap();
        let empty = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        assert_eq!(
            wait_for_browser(&mut child, &empty).await.unwrap_err(),
            missing_library("libnspr4.so", "libnspr4")
        );
    }

    fn archive(name: &str) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"test shell").unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[tokio::test]
    async fn publishes_only_a_verified_shell_and_reuses_it_offline() {
        let browser = super::super::Browser::new(tuki_protocol::BrowserHost::Headless);
        let startup = Startup(&browser.0.changes);
        let relative = Path::new("shell/browser");
        let root = std::env::temp_dir().join(format!("shell-test-{}", uuid::Uuid::new_v4()));
        let legacy = root.join(VERSION).join(relative);
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        std::fs::write(&legacy, b"old unverified copy").unwrap();

        let bytes = vec![0u8; 1 << 20];
        let bytes_digest = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(&bytes));
        let valid = archive("shell/browser");
        let missing = archive("shell/other");
        let digest = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(&valid));
        let wrong_digest = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(&missing));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let app = axum::Router::new()
                .route("/progress", axum::routing::get(move || async { bytes }))
                .route("/shell", axum::routing::get(move || async { valid }))
                .route("/other", axum::routing::get(move || async { missing }));
            axum::serve(listener, app).await.unwrap();
        });

        let part = root.join("part");
        download(&format!("{url}/progress"), &part, &bytes_digest, &startup)
            .await
            .unwrap();
        let state = serde_json::to_value(browser.list()).unwrap();
        assert_eq!(state["startup"], "Downloading browser… 1 of 1 MiB");
        std::fs::remove_file(part).unwrap();
        for (endpoint, expected, error) in [
            ("offline", &digest, "404"),
            ("shell", &wrong_digest, "SHA-256"),
            ("other", &wrong_digest, "did not contain"),
        ] {
            let result = install_shell(
                &root,
                relative,
                &format!("{url}/{endpoint}"),
                expected,
                &startup,
            )
            .await;
            assert!(result.unwrap_err().contains(error), "expected {error}");
            assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);
            assert_eq!(std::fs::read(&legacy).unwrap(), b"old unverified copy");
        }

        let url = format!("{url}/shell");
        let installed = install_shell(&root, relative, &url, &digest, &startup)
            .await
            .unwrap();
        assert_eq!(
            browser.list().startup.as_deref(),
            Some("Unpacking browser…")
        );
        drop(startup);
        assert!(browser.list().startup.is_none());
        let startup = Startup(&browser.0.changes);
        server.abort();
        assert_eq!(std::fs::read(&installed).unwrap(), b"test shell");
        assert_eq!(
            install_shell(&root, relative, &url, &digest, &startup)
                .await
                .unwrap(),
            installed
        );
        assert!(browser.list().startup.is_none());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 2);
        std::fs::remove_dir_all(root).unwrap();
    }
}

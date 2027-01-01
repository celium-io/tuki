//! The host's GitHub CLI supplies authentication. Never read tokens or relay stderr.
use super::{Duration, Result, Value, workspace};
use std::process::Stdio;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

const LIMIT: u64 = 4 * 1024 * 1024;
const UNAVAILABLE: &str = "Install GitHub CLI on the Tuki host and sign in with gh auth login.";
const FAILED: &str = "GitHub CLI failed. Check your login, repository access and the current state on GitHub before retrying.";

pub(in crate::runtime) async fn origin(root: &str) -> Result<String> {
    const INVALID: &str =
        "Configure one GitHub origin using HTTPS or Git SSH without embedded credentials.";
    let raw = workspace::git(
        std::path::Path::new(root),
        &["remote", "get-url", "--all", "origin"],
    )
    .await
    .map_err(|_| INVALID)?;
    let value = raw.trim_end_matches(['\n', '\r']);
    repository_name(value)
}

pub(super) fn repository_name(value: &str) -> Result<String> {
    const INVALID: &str = "Choose a single GitHub destination without credentials.";
    let slug = [
        "https://github.com/",
        "git@github.com:",
        "ssh://git@github.com/",
    ]
    .iter()
    .find_map(|prefix| value.strip_prefix(prefix))
    .ok_or(INVALID)?;
    let slug = slug.strip_suffix(".git").unwrap_or(slug);
    let (owner, name) = slug.split_once('/').ok_or(INVALID)?;
    if [owner, name].iter().any(|s| {
        s.is_empty()
            || s.len() > 100
            || matches!(*s, "." | "..")
            || !s
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    }) {
        return Err(INVALID.into());
    }
    Ok(slug.to_owned())
}

async fn run(args: &[&str], body: Option<Value>, truncate: bool) -> Result<String> {
    let mut command = Command::new("gh");
    #[cfg(not(debug_assertions))]
    if std::env::var_os("TUKI_TEST_GH_COMMAND").is_some() {
        return Err("The scripted CLI requires a debug build.".into());
    }
    // Allow a scripted CLI in integration tests without a login or network.
    #[cfg(debug_assertions)]
    if let Ok(value) = std::env::var("TUKI_TEST_GH_COMMAND") {
        let parts: Vec<String> = serde_json::from_str(&value)?;
        let (exe, flags) = parts.split_first().ok_or(UNAVAILABLE)?;
        command = Command::new(exe);
        command.args(flags);
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("TUKI_")
        {
            command.env_remove(key);
        }
    }
    command
        .env("GH_HOST", "github.com")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_PAGER", "")
        .env_remove("GH_DEBUG")
        .args(args)
        .stdin(if body.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|_| UNAVAILABLE)?;
    tokio::time::timeout(Duration::from_secs(35), async {
        if let Some(body) = body {
            child
                .stdin
                .take()
                .ok_or(FAILED)?
                .write_all(&serde_json::to_vec(&body)?)
                .await
                .map_err(|_| FAILED)?;
        }
        let mut bytes = Vec::new();
        let limit = if truncate { 128 * 1024 } else { LIMIT };
        let mut stderr = child.stderr.take().ok_or(FAILED)?;
        let error = async {
            let mut diagnostic = Vec::new();
            (&mut stderr)
                .take(4096)
                .read_to_end(&mut diagnostic)
                .await?;
            tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await?;
            Ok::<_, std::io::Error>(String::from_utf8_lossy(&diagnostic).contains("HTTP 404"))
        };
        let stdout = child.stdout.take().ok_or(FAILED)?;
        let output = async { stdout.take(limit + 1).read_to_end(&mut bytes).await };
        let (_, missing) = tokio::try_join!(output, error)?;
        if bytes.len() as u64 > limit {
            if !truncate {
                return Err("GitHub response is too large to display.".into());
            }
            bytes.truncate(limit as usize);
            bytes.extend_from_slice(b"\n[Output truncated]");
        } else if !child.wait().await?.success() {
            if missing && args.iter().any(|arg| arg.contains("/git/ref/heads/")) {
                return Err(
                    "Publish the current branch and refresh before creating a pull request.".into(),
                );
            }
            return Err(FAILED.into());
        }
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })
    .await
    .map_err(|_| "GitHub timed out. Check the operation on GitHub before retrying.")?
}

pub(super) async fn api(
    repo: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value> {
    let route = if path.is_empty() {
        format!("repos/{repo}")
    } else {
        format!("repos/{repo}/{path}")
    };
    let mut args = vec![
        "api",
        "--hostname",
        "github.com",
        "--method",
        method,
        &route,
    ];
    if body.is_some() {
        args.extend(["--input", "-"]);
    }
    let text = run(&args, body, false).await?;
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|_| "GitHub returned invalid JSON.".into())
}

pub(super) async fn get(repo: &str, path: &str) -> Result<Value> {
    api(repo, "GET", path, None).await
}

pub(super) async fn graphql(body: Value) -> Result<Value> {
    let text = run(
        &["api", "--hostname", "github.com", "graphql", "--input", "-"],
        Some(body),
        false,
    )
    .await?;
    serde_json::from_str(&text).map_err(|_| "GitHub returned invalid JSON.".into())
}

pub(super) async fn logs(repo: &str, id: &str, attempt: u32) -> Result<String> {
    run(
        &[
            "run",
            "view",
            id,
            "--repo",
            &format!("github.com/{repo}"),
            "--attempt",
            &attempt.to_string(),
            "--log-failed",
        ],
        None,
        true,
    )
    .await
}

pub(super) async fn diff(repo: &str, id: &str) -> Result<String> {
    run(
        &[
            "api",
            "--hostname",
            "github.com",
            &format!("repos/{repo}/pulls/{id}"),
            "-H",
            "Accept: application/vnd.github.diff",
        ],
        None,
        true,
    )
    .await
}

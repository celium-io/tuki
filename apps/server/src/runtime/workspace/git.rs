use super::{Command, Duration, LIMIT, Path, Result};
use process_wrap::tokio::{ChildWrapper, CommandWrap, KillOnDrop};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub(in crate::runtime) async fn git(root: &Path, args: &[&str]) -> Result<String> {
    execute(root, args, None, false).await
}

struct Running(Box<dyn ChildWrapper>);
impl Drop for Running {
    fn drop(&mut self) {
        if matches!(self.0.try_wait(), Ok(None)) {
            let _ = self.0.start_kill();
        }
    }
}

fn command(root: &Path, args: &[&str], input: bool) -> Command {
    let mut cmd = Command::new("git");

    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if name.starts_with("GIT_") || name.starts_with("TUKI_") || name.starts_with("ELECTRON_") {
            cmd.env_remove(key);
        }
    }
    cmd.current_dir(root)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "--no-optional-locks",
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
        ]);
    let network = matches!(args[0], "clone" | "fetch" | "push");
    if network {
        cmd.env("GIT_ALLOW_PROTOCOL", "https:ssh:file")
            .env("GCM_INTERACTIVE", "never");
    }
    if !matches!(args[0], "commit" | "push") {
        cmd.args(["-c", "core.hooksPath=/dev/null"]);
    }

    use std::process::Stdio;
    cmd.args(args)
        .stdin(if input { Stdio::piped() } else { Stdio::null() })
        .stderr(Stdio::piped())
        .stdout(Stdio::piped());
    cmd
}

const PLAIN: &str = "This folder is not a Git repository.";

// Filter NUL records as they arrive. A long list must never cause a switch to a
// filesystem walk that would include ignored files.
pub(super) async fn paths(root: &Path, needle: &str) -> Result<Option<(Vec<String>, bool)>> {
    let mut names = vec![];
    let mut size = 0;
    let mut truncated = false;
    let repository = ls_files(
        root,
        &[
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "--deduplicate",
            "-z",
            "--",
            ".",
        ],
        |bytes| {
            if truncated {
                return;
            }
            let Ok(name) = std::str::from_utf8(bytes) else {
                return;
            };
            if !needle.is_empty() && !name.to_lowercase().contains(needle) {
                return;
            }
            size += name.len();
            if names.len() >= 10000 || size > LIMIT {
                truncated = true;
            } else {
                names.push(name.to_owned());
            }
        },
    )
    .await?;
    Ok(repository.then_some((names, truncated)))
}

// A lower-case tag or S can hide an edit from status. Check the entire
// listing, including records beyond the preview limit.
pub(super) async fn check_index(root: &Path) -> Result<()> {
    let mut visible = true;
    let repository = ls_files(root, &["ls-files", "--cached", "-v", "-z"], |entry| {
        visible &= entry.starts_with(b"H ");
    })
    .await;
    match repository {
        Ok(true) if visible => Ok(()),
        Ok(true) => Err(
            "Git index flags may hide local edits. Review git ls-files -v in the terminal.".into(),
        ),
        _ => Err("Could not verify the Git index. Refresh to check for local edits.".into()),
    }
}

async fn ls_files(root: &Path, args: &[&str], mut visit: impl FnMut(&[u8])) -> Result<bool> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let mut cmd = command(root, args, false);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd.kill_on_drop(true).spawn()?;
    let mut stderr = child.stderr.take().ok_or("Missing Git error stream")?;
    let stdout = child.stdout.take().ok_or("Missing Git output")?;
    let read = async {
        let mut reader = BufReader::new(stdout);
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            if reader.read_until(0, &mut bytes).await? == 0 {
                break;
            }
            if bytes.pop() != Some(0) {
                return Err("Incomplete file listing.".into());
            }
            visit(&bytes);
        }
        Result::Ok(())
    };
    let drain = async {
        let mut error = vec![];
        (&mut stderr).take(4096).read_to_end(&mut error).await?;
        tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await?;
        Ok::<_, std::io::Error>(error)
    };
    tokio::time::timeout(Duration::from_secs(10), async {
        let (listing, drained) = tokio::join!(read, drain);
        let error = drained?;
        if child.wait().await?.success() {
            listing?;
            return Ok(true);
        }
        let message = failure("ls-files", &error, false);
        if message == PLAIN {
            Ok(false)
        } else {
            Err(message.into())
        }
    })
    .await
    .map_err(|_| "Git timed out while listing files.")?
}

pub(super) async fn execute(
    root: &Path,
    args: &[&str],
    input: Option<&[u8]>,
    details: bool,
) -> Result<String> {
    let cmd = command(root, args, input.is_some());
    let network = matches!(args[0], "clone" | "fetch" | "push");
    let long = matches!(args[0], "commit" | "push");
    let mut command = CommandWrap::from(cmd);
    command.wrap(KillOnDrop);
    #[cfg(windows)]
    command.wrap(process_wrap::tokio::CreationFlags(0x08000000));
    if long {
        #[cfg(windows)]
        command.wrap(process_wrap::tokio::JobObject);
        #[cfg(unix)]
        command.wrap(process_wrap::tokio::ProcessGroup::leader());
    }
    let mut child = Running(command.spawn()?);
    let seconds = if long {
        900
    } else if network || matches!(args[0], "switch" | "worktree" | "merge") {
        120
    } else {
        10
    };
    tokio::time::timeout(Duration::from_secs(seconds), async {
        let mut out = child
            .0
            .stdout()
            .take()
            .ok_or("Missing Git output")?
            .take(LIMIT as u64 + 1);
        let mut err = child.0.stderr().take().ok_or("Missing Git error stream")?;
        let stdin = child.0.stdin().take();
        let mut bytes = Vec::new();
        let mut diagnostic = Vec::new();
        tokio::try_join!(
            async {
                if let (Some(mut writer), Some(data)) = (stdin, input) {
                    writer.write_all(data).await?;
                }
                Ok::<_, std::io::Error>(())
            },
            async {
                out.read_to_end(&mut bytes).await?;
                drop(out);
                Ok(())
            },
            async {
                (&mut err).take(16384).read_to_end(&mut diagnostic).await?;
                tokio::io::copy(&mut err, &mut tokio::io::sink()).await?;
                Ok(())
            }
        )?;
        if bytes.len() > LIMIT {
            return Err("Git output exceeds the 2 MiB preview limit.".into());
        }
        if !child.0.wait().await?.success() {
            return Err(failure(args[0], &diagnostic, details).into());
        }
        if long {
            return Ok(String::new());
        }
        Ok(String::from_utf8(bytes)?)
    })
    .await
    .map_err(|_| "Git timed out. Check the repository before retrying.")?
}

fn failure(action: &str, bytes: &[u8], details: bool) -> String {
    let output = String::from_utf8_lossy(bytes);
    let lower = output.to_lowercase();
    let message = if lower.contains("not a git repository") {
        PLAIN
    } else if lower.contains("index.lock") {
        "The Git index is locked. Wait for other Git operations to finish before retrying."
    } else if lower.contains("identity unknown")
        || lower.contains("empty ident")
        || lower.contains("user.email")
        || lower.contains("email address")
    {
        "Set user.name and user.email for this repository before committing."
    } else if action == "push"
        && (lower.contains("non-fast-forward") || lower.contains("fetch first"))
    {
        "Push failed. The remote is ahead or has diverged. Fetch and review the branch before pushing."
    } else if lower.contains("authentication failed") || lower.contains("permission denied") {
        "Git access denied. Check the repository address and your credentials."
    } else if action == "push" {
        "Push failed. Check the remote and push hooks."
    } else if action == "commit" {
        "Commit failed. Check your commit hooks and signing settings."
    } else {
        "Git failed. Check the project and refresh."
    };
    if !details {
        return message.into();
    }
    let mut lines = Vec::new();
    let mut private = false;
    for line in output.lines().take(10) {
        let key = line.to_lowercase();
        if key.contains("-----begin") {
            private = true
        }
        let unsafe_line = private
            || line.chars().any(|c| {
                c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
            })
            || [
                "://",
                "@",
                "token",
                "secret",
                "credential",
                "authorization",
                "cookie",
                "password",
                "passwd",
                "bearer",
                "api_key",
                "api-key",
                "apikey",
                "private key",
                "ghp_",
                "gho_",
                "github_pat_",
                "sk-",
                "ssh-",
                "access_key",
                "signature",
                "=",
                "/users/",
                "\\users\\",
                "/home/",
            ]
            .iter()
            .any(|x| key.contains(x))
            || line
                .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
                .any(|s| s.len() >= 24);
        if key.contains("-----end") {
            private = false
        }
        lines.push(if unsafe_line {
            "[private output hidden]"
        } else {
            line
        });
    }
    if lines.is_empty() {
        return message.into();
    }
    format!(
        "{message}\n{}",
        lines.join("\n").chars().take(2000).collect::<String>()
    )
}

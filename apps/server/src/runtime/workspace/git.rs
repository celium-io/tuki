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
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false"]);
    // check-ignore rejects the literal pathspec magic even with --stdin.
    if args[0] != "check-ignore" {
        cmd.arg("--literal-pathspecs");
    }
    #[cfg(windows)]
    cmd.args(["-c", "core.longpaths=true"]);
    if args[0] == "submodule" {
        cmd.env("GIT_ALLOW_PROTOCOL", "https:ssh")
            .env("GCM_INTERACTIVE", "never");
    }
    let network = matches!(args[0], "clone" | "fetch" | "push");
    if network {
        cmd.env("GIT_ALLOW_PROTOCOL", "https:ssh:file")
            .env("GCM_INTERACTIVE", "never");
    }
    if !(matches!(args[0], "commit" | "push") || args[0] == "merge" && args.contains(&"--no-edit"))
    {
        if matches!(args[0], "status" | "diff") {
            cmd.env("GIT_NO_LAZY_FETCH", "1");
        }
        cmd.args(["-c", "core.hooksPath=/dev/null"]);
    }

    use std::process::Stdio;
    cmd.args(args)
        .stdin(if input { Stdio::piped() } else { Stdio::null() })
        .stderr(Stdio::piped())
        .stdout(Stdio::piped());
    cmd
}

const DIAGNOSTIC_LIMIT: usize = 16 * 1024;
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

pub(in crate::runtime) async fn ls_files(
    root: &Path,
    args: &[&str],
    visit: impl FnMut(&[u8]),
) -> Result<bool> {
    ls_files_in(root, args, None, visit).await
}

pub(super) async fn ls_files_in(
    root: &Path,
    args: &[&str],
    index: Option<&Path>,
    mut visit: impl FnMut(&[u8]),
) -> Result<bool> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let mut cmd = command(root, args, false);
    if let Some(index) = index {
        cmd.env("GIT_INDEX_FILE", index);
    }
    // Settlement must stay local. Older Git versions reject --no-lazy-fetch.
    cmd.env("GIT_NO_LAZY_FETCH", "1");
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
        let message = failure("ls-files", &error, &[]);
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
    Ok(String::from_utf8(
        Box::pin(bytes(root, args, input, details)).await?,
    )?)
}

pub(super) async fn bytes(
    root: &Path,
    args: &[&str],
    input: Option<&[u8]>,
    details: bool,
) -> Result<Vec<u8>> {
    run(command(root, args, input.is_some()), args, input, details).await
}

pub(super) async fn write_index(
    root: &Path,
    index: &Path,
    args: &[&str],
    input: Option<&[u8]>,
) -> Result<()> {
    let mut cmd = command(root, args, input.is_some());
    cmd.env("GIT_INDEX_FILE", index);
    run(cmd, args, input, false).await?;
    Ok(())
}

async fn run(cmd: Command, args: &[&str], input: Option<&[u8]>, details: bool) -> Result<Vec<u8>> {
    let network = matches!(args[0], "clone" | "fetch" | "push");
    let long =
        matches!(args[0], "commit" | "push" | "submodule") || (args[0] == "merge" && details);
    let mut command = CommandWrap::from(cmd);
    command.wrap(KillOnDrop);
    #[cfg(windows)]
    command.wrap(process_wrap::tokio::CreationFlags(0x08000000));
    if long || network || args[0] == "merge" {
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
        let mut summary = Vec::new();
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
                // Bound memory even if a hook prints an unterminated line. Keep both
                // the initial diagnosis and the last complete lines, masking before eviction.
                let mut buf = vec![0; 4096];
                let mut line = Vec::new();
                let mut private = false;
                let mut tail = std::collections::VecDeque::new();
                let mut count = 0;
                loop {
                    let n = err.read(&mut buf).await?;
                    summary.extend_from_slice(&buf[..n.min(DIAGNOSTIC_LIMIT - summary.len())]);
                    if !details {
                        if n == 0 {
                            break;
                        }
                        continue;
                    }
                    for &b in &buf[..n] {
                        if b == b'\n' {
                            let safe = masked(&line, &mut private);
                            if count < 4 {
                                diagnostic.extend_from_slice(safe.as_bytes());
                                diagnostic.push(b'\n');
                            } else {
                                if tail.len() == 32 {
                                    tail.pop_front();
                                }
                                tail.push_back(safe);
                            }
                            line.clear();
                            count += 1;
                        } else if line.len() < 1025 {
                            line.push(b);
                        }
                    }
                    if n == 0 {
                        break;
                    }
                }
                if count > 36 {
                    diagnostic.extend_from_slice(b"... earlier output omitted ...\n");
                }
                for entry in tail {
                    diagnostic.extend_from_slice(entry.as_bytes());
                    diagnostic.push(b'\n');
                }
                if !line.is_empty() {
                    diagnostic.extend_from_slice(masked(&line, &mut private).as_bytes());
                }
                Ok(())
            }
        )?;
        if bytes.len() > LIMIT {
            return Err("Git output exceeds the 2 MiB preview limit.".into());
        }
        let status = child.0.wait().await?;
        // --check returns 2 for findings, including ordinary whitespace warnings.
        if !status.success()
            && !(args.starts_with(&["diff", "--cached", "--check"]) && status.code() == Some(2))
            && !(args.first() == Some(&"check-ignore") && status.code() == Some(1))
        {
            return Err(failure(args[0], &summary, &diagnostic).into());
        }
        // Porcelain status can succeed after skipping an entire directory. Never
        // let partial stdout authorize a removal, even if the warning was clipped.
        if matches!(args, ["status", ..] | ["--no-lazy-fetch", "status", ..])
            && incomplete_status(&summary)
        {
            let reason = if String::from_utf8_lossy(&summary).contains("Filename too long") {
                "A path is too long. Shorten it or move the project closer to the drive root."
            } else {
                "Run git status in the project terminal and resolve the warnings."
            };
            return Err(format!("Git could not check all files. {reason}").into());
        }
        if long {
            return Ok(Vec::new());
        }
        Ok(bytes)
    })
    .await
    .map_err(|_| "Git timed out. Check the repository before retrying.")?
}

// Ignore configuration notices that do not affect traversal. Treat a truncated
// diagnosis or any unrecognized warning as an incomplete result.
fn incomplete_status(summary: &[u8]) -> bool {
    summary.len() == DIAGNOSTIC_LIMIT
        || String::from_utf8_lossy(summary).lines().any(|line| {
            !line.starts_with("warning: ignoring unknown core.fsync component ")
                && !line.starts_with("warning: safe.directory ")
                && !line.starts_with("hint: ")
        })
}

#[test]
fn status_keeps_scan_failures_after_configuration_notices() {
    let notice = b"warning: ignoring unknown core.fsync component 'extra'\n";
    assert!(!incomplete_status(notice));
    assert!(incomplete_status(
        &[
            notice.as_slice(),
            b"warning: could not open directory 'dir/': Permission denied\n"
        ]
        .concat()
    ));
    assert!(incomplete_status(&vec![b'x'; DIAGNOSTIC_LIMIT]));
}

fn failure(action: &str, bytes: &[u8], diagnostic: &[u8]) -> String {
    let output = String::from_utf8_lossy(bytes);
    if let Some(line) = output.strip_prefix("fatal: detected dubious ownership in repository at '")
    {
        let message = "Git blocked this repository because it belongs to another user.";
        // Only reproduce Git's one-folder advice. Never forward arbitrary stderr
        // (including hook output) as a command to run.
        if matches!(
            action,
            "rev-parse" | "status" | "ls-files" | "for-each-ref" | "remote"
        ) && let Some(path) = line.lines().next().and_then(|s| s.strip_suffix('\''))
            && (path.starts_with('/') || Path::new(path).is_absolute())
            && !path.contains([
                '*', '\'', '\u{fffd}', '\u{2018}', '\u{2019}', '\u{201a}', '\u{201b}',
            ])
            && !path.chars().any(|c| {
                c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
        {
            let prefix = if path.starts_with("//") {
                "%(prefix)/"
            } else {
                ""
            };
            const ADVICE: &str = "git config --global --add safe.directory ";
            let value = format!("{prefix}{path}");
            let quoted = format!("'{value}'");
            if let Some(argument) = output
                .lines()
                .filter_map(|s| s.trim().strip_prefix(ADVICE))
                .find(|arg| {
                    *arg == quoted
                        || (*arg == value
                            && arg
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"/.:_-".contains(&b)))
                })
            {
                let command = format!("{ADVICE}{argument}");
                return format!(
                    "{message} Only if you trust this folder and its owner, run this in the terminal, then refresh Changes:\n{command}"
                );
            }
        }
        return format!(
            "{message} Run git status in the terminal to review the ownership warning before deciding whether to trust this folder."
        );
    }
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

    let output = String::from_utf8_lossy(diagnostic);
    if output.trim().is_empty() {
        return message.into();
    }
    format!("{message}\n{}", output.trim_end())
}

#[test]
fn ownership_advice_is_limited_to_the_reported_folder() {
    let bare = "git config --global --add safe.directory /srv/garden";
    let local =
        format!("fatal: detected dubious ownership in repository at '/srv/garden'\n\t{bare}\n");
    assert!(failure("rev-parse", local.as_bytes(), &[]).ends_with(bare));
    let path = "//wsl.localhost/Example/home/demo/garden plan";
    let command = format!("git config --global --add safe.directory '%(prefix)/{path}'");
    let error = |advice: &str| {
        format!(
            "fatal: detected dubious ownership in repository at '{path}'\nTo add an exception for this directory, call:\n\n\t{advice}\nprivate details\n"
        )
    };
    let message = failure("rev-parse", error(&command).as_bytes(), &[]);
    assert!(message.contains("trust this folder"));
    assert!(message.ends_with(&command));
    assert_eq!(failure("remote", error(&command).as_bytes(), &[]), message);
    for advice in [
        command.replace(path, "*"),
        command.replace(path, "/other"),
        format!("{command} && echo unrelated"),
    ] {
        assert!(!failure("status", error(&advice).as_bytes(), &[]).contains("git config"));
    }
    assert!(!failure("push", error(&command).as_bytes(), &[]).contains("git config"));
}

fn masked(bytes: &[u8], private: &mut bool) -> String {
    let raw = strip_ansi_escapes::strip_str(String::from_utf8_lossy(bytes)).replace('\t', " ");
    let line = raw.trim_end_matches('\r');
    let key = line.to_lowercase();
    if key.contains("-----begin") {
        *private = true
    }
    let line = line.trim_start();
    let line = line.strip_prefix("> ").unwrap_or(line);
    let package = line.split_whitespace().next().is_some_and(|word| {
        let Some((name, version)) = word.rsplit_once('@') else {
            return false;
        };
        !name.is_empty()
            && name
                .trim_start_matches('@')
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c))
            && version.split('.').count() == 3
            && version.split('.').all(|v| v.parse::<u32>().is_ok())
            && !line.strip_prefix(word).unwrap_or(line).contains('@')
    });
    let unsafe_line = *private
        || bytes.len() > 1024
        || (line.contains('@') && !package)
        || key
            .replace("===", "")
            .replace("==", "")
            .replace("=>", "")
            .replace("!=", "")
            .contains('=')
        || line
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        || [
            "://",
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
        *private = false
    }
    if unsafe_line {
        "[private output hidden]".into()
    } else {
        line.to_owned()
    }
}

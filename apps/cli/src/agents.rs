use crate::{ask, host::Server};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::IsTerminal,
    path::{Path, PathBuf},
    process::Stdio,
};
use tuki_protocol::WorkspaceCommand as Cmd;

#[derive(clap::Subcommand)]
pub enum Action {
    /// Show registered adapters and their state.
    List,
    /// Register a trusted local ACP executable. Arguments are saved in the profile.
    Add {
        id: String,
        executable: PathBuf,
        #[arg(last = true)]
        args: Vec<String>,
    },
    /// Install an explicit npm adapter package, for example package-name@1.2.3.
    Install {
        id: String,
        package: String,
        /// Confirm trust without prompting.
        #[arg(long)]
        yes: bool,
    },
    Enable {
        id: String,
    },
    Disable {
        id: String,
    },
    Remove {
        id: String,
    },
}

impl Action {
    pub fn id(&self) -> Option<&str> {
        match self {
            Self::List => None,
            Self::Add { id, .. }
            | Self::Install { id, .. }
            | Self::Enable { id }
            | Self::Disable { id }
            | Self::Remove { id } => Some(id),
        }
    }
}

pub fn prompt() -> Result<Option<Action>> {
    eprintln!("Sign in through your agent's own terminal login under this OS account.");
    for name in ["claude-agent-acp", "codex-acp"] {
        if let Some(path) = env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .filter(|p| p.is_absolute())
            .map(|p| p.join(format!("{name}{}", env::consts::EXE_SUFFIX)))
            .find(|p| p.is_file())
        {
            eprintln!("Detected {}", path.display());
        }
    }
    let id = ask("Agent ID (claude, codex or registry-<name>, Enter to skip):")?;
    if id.is_empty() {
        return Ok(None);
    }
    let path = ask("Trusted ACP executable path (Enter for npm):")?;
    if path.is_empty() {
        let package = ask("Exact npm package and version:")?;
        ensure!(
            ask("Allow this npm adapter to run under your account? [y/N]")?
                .eq_ignore_ascii_case("y"),
            "Cancelled."
        );
        Ok(Some(Action::Install {
            id,
            package,
            yes: true,
        }))
    } else {
        ensure!(
            ask("Allow this adapter to run under your account? [y/N]")?.eq_ignore_ascii_case("y"),
            "Cancelled."
        );
        let args = ask("Adapter arguments as a JSON array (no credentials, Enter for none):")?;
        Ok(Some(Action::Add {
            id,
            executable: path.into(),
            args: if args.is_empty() {
                vec![]
            } else {
                serde_json::from_str(&args)?
            },
        }))
    }
}

fn package(spec: &str) -> Result<(&str, &str)> {
    let (name, version) = spec.rsplit_once('@').context("Include an exact version")?;
    semver::Version::parse(version)?;
    let valid = |part: &str| {
        part.starts_with(|c: char| c.is_ascii_alphanumeric())
            && part
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c))
    };
    ensure!(
        valid(name)
            || name
                .strip_prefix('@')
                .and_then(|s| s.split_once('/'))
                .is_some_and(|(a, b)| valid(a) && valid(b)),
        "Expected an npm package name and exact version."
    );
    Ok((name, version))
}

fn npm_executable(folder: &Path, name: &str, version: &str) -> Result<PathBuf> {
    let root = dunce::canonicalize(folder)?.join("node_modules").join(name);
    ensure!(
        dunce::canonicalize(&root)? == root,
        "Invalid npm package directory."
    );
    let manifest = root.join("package.json");
    ensure!(
        fs::symlink_metadata(&manifest)?.is_file(),
        "Invalid npm manifest."
    );
    let pkg: Value = serde_json::from_slice(&fs::read(manifest)?)?;
    ensure!(
        pkg["version"] == version && pkg["name"] == name,
        "Installed package identity mismatch."
    );
    let bin = &pkg["bin"];
    let target = bin
        .as_str()
        .or_else(|| {
            let entries = bin.as_object()?;
            let first = entries.values().next()?;
            entries
                .get(name.rsplit('/').next()?)
                .or_else(|| {
                    entries
                        .values()
                        .all(|value| value == first)
                        .then_some(first)
                })?
                .as_str()
        })
        .context("Expected a single adapter executable.")?;
    ensure!(
        !target.contains('\\')
            && !target.contains(':')
            && Path::new(target).components().all(|part| matches!(
                part,
                std::path::Component::CurDir | std::path::Component::Normal(_)
            )),
        "Invalid adapter path."
    );
    let path = dunce::canonicalize(root.join(target))?;
    ensure!(
        path.is_file() && path.starts_with(&root),
        "Invalid adapter executable."
    );
    Ok(path)
}

async fn install(dir: &Path, id: &str, spec: &str, yes: bool) -> Result<Value> {
    let (name, version) = package(spec)?;
    ensure!(
        yes || std::io::stdin().is_terminal(),
        "Use --yes after reviewing the package."
    );
    ensure!(
        yes || ask(&format!(
            "Install and trust {spec} to run under this account? [y/N]"
        ))?
        .eq_ignore_ascii_case("y"),
        "Cancelled."
    );
    let key = uuid::Uuid::new_v4().to_string();
    let folder = dir.join("agents").join(&key);
    let (node, npm) = crate::host::npm()?;
    fs::create_dir_all(&folder)?;
    let candidate = async {
        let status = tokio::time::timeout(
            std::time::Duration::from_secs(240),
            tokio::process::Command::new(&node)
                .arg(npm)
                .args([
                    "install",
                    "--no-audit",
                    "--no-fund",
                    "--ignore-scripts",
                    "--omit=dev",
                    "--prefix",
                ])
                .arg(&folder)
                .arg(spec)
                .current_dir(&folder)
                .kill_on_drop(true)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .status(),
        )
        .await??;
        ensure!(status.success(), "npm install failed.");
        let path = npm_executable(&folder, name, version)?;
        let mut agent =
            json!({"id":id,"name":name,"version":version,"installId":key,"automatic":false});
        fs::write(folder.join("install.json"), serde_json::to_vec(&agent)?)?;
        agent["command"] = if path.extension().is_some_and(|ext| ext == "exe") {
            json!([path])
        } else {
            json!(["tuki:node", path])
        };
        Ok(agent)
    }
    .await;
    if candidate.is_err() {
        let _ = fs::remove_dir_all(folder);
    }
    candidate
}

pub async fn run(server: &Server, action: Action) -> Result<Value> {
    let current = server.request(Cmd::Agents).await?;
    let Some(id) = action.id().map(str::to_owned) else {
        return Ok(current);
    };
    ensure!(
        tuki_protocol::valid_agent_id(&id),
        "Use claude, codex or registry-<name>."
    );
    let revision = current
        .as_array()
        .and_then(|a| a.iter().find(|v| v["id"] == id))
        .and_then(|v| v["revision"].as_str())
        .map(String::from);
    let command = match action {
        Action::List => unreachable!(),
        Action::Add {
            executable, args, ..
        } => {
            let executable = dunce::canonicalize(executable)?;
            ensure!(executable.is_file(), "Choose an ACP executable.");
            let mut command = vec![
                executable
                    .to_str()
                    .context("Invalid executable path")?
                    .to_owned(),
            ];
            command.extend(args);
            Cmd::SaveAgent {
                agent: json!({"name":id,"version":"local","command":command}),
                id,
                revision: None,
            }
        }
        Action::Install { package, yes, .. } => {
            let agent = install(&server.profile, &id, &package, yes).await?;
            Cmd::SaveAgent {
                id,
                revision,
                agent,
            }
        }
        Action::Remove { .. } => Cmd::UninstallAgent {
            id,
            revision: revision.context("Unknown agent")?,
        },
        Action::Enable { .. } | Action::Disable { .. } => Cmd::Enable {
            id,
            revision: revision.context("Unknown agent")?,
            enabled: matches!(action, Action::Enable { .. }),
        },
    };
    let cleanup = matches!(command, Cmd::UninstallAgent { .. } | Cmd::SaveAgent { .. });
    let result = server.request(command).await;
    if cleanup && result.is_ok() {
        server.request(Cmd::CleanAgentFiles).await?;
    }
    result
}

#[cfg(test)]
mod tests;

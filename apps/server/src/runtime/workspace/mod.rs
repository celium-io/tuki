pub(in crate::runtime) mod github;
pub(in crate::runtime) mod terminal;
use super::{
    Arc, Duration, HashMap, Hub, Mutex, PathBuf, Result, Value, Viewer, json, phones,
    project_context, uuid,
};
use sha2::{Digest, Sha256};
use std::path::{Component, Path};
use tokio::{io::AsyncReadExt, process::Command};
use tuki_protocol::{
    FileChange, FileEntry, FileRevision, GitAction, WorkspaceChanges, WorkspacePage, WorkspaceQuery,
};

pub(crate) mod checkpoints;
mod document;
pub(super) use document::save_document;
mod repository;
pub(super) use repository::{git_lock, repository};

const LIMIT: usize = 2 * 1024 * 1024;
fn relative(path: &str) -> Result<&Path> {
    let value = Path::new(path);
    if path.contains(['\0', ':', '\\'])
        || value
            .components()
            .any(|c| !matches!(c,Component::Normal(s) if !s.eq_ignore_ascii_case(".git")))
    {
        return Err("Choose a path inside the project.".into());
    }
    Ok(value)
}
fn checked(root: &Path, path: &str) -> Result<PathBuf> {
    let file = root.join(relative(path)?).canonicalize()?;
    let local = file
        .strip_prefix(root)
        .map_err(|_| "Choose a file inside the project.")?;
    if local
        .components()
        .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err("Choose a project file.".into());
    }
    Ok(file)
}
pub(super) async fn git(root: &Path, args: &[&str]) -> Result<String> {
    let mut cmd = Command::new("git");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if name.starts_with("GIT_") || name.starts_with("TUKI_") || name.starts_with("ELECTRON_") {
            cmd.env_remove(key);
        }
    }
    cmd.current_dir(root).env("GIT_TERMINAL_PROMPT", "0").args([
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
    let mut child = cmd
        .args(args)
        .kill_on_drop(true)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .spawn()?;
    let slow = network || matches!(args[0], "worktree" | "switch" | "commit");
    tokio::time::timeout(Duration::from_secs(if slow { 120 } else { 10 }), async {
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .ok_or("Missing output")?
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .await?;
        if bytes.len() > LIMIT {
            return Err("Git output exceeds the 2 MiB preview limit.".into());
        }
        if !child.wait().await?.success() {
            return Err("Git failed. Check the project and refresh.".into());
        }
        Ok(String::from_utf8(bytes)?)
    })
    .await?
}
// Read the whole checkout even when the project starts in a subdirectory.
// With -v, lowercase tags and S can hide local edits from git status.
pub(super) async fn tracked_index(path: &Path) -> Option<(PathBuf, String)> {
    let top = git(path, &["--no-lazy-fetch", "rev-parse", "--show-toplevel"])
        .await
        .ok()?;
    let root = PathBuf::from(top.trim_end_matches(['\r', '\n']));
    let files = git(
        &root,
        &["--no-lazy-fetch", "ls-files", "-z", "-v", "--cached"],
    )
    .await
    .ok()?;
    Some((root, files))
}

async fn changes(root: &Path) -> Result<WorkspaceChanges> {
    let (prefix, status, diff) = tokio::try_join!(
        git(root, &["rev-parse", "--show-prefix"]),
        git(
            root,
            &[
                "status",
                "--porcelain=v1",
                "-z",
                "--branch",
                "--no-renames",
                "--untracked-files=all",
                "--ignore-submodules=all",
                "--",
                "."
            ]
        ),
        git(
            root,
            &[
                "diff",
                "--cached",
                "--no-ext-diff",
                "--no-textconv",
                "--ignore-submodules=none",
                "--no-renames",
                "--no-abbrev",
                "--no-relative",
                "--raw",
                "-z"
            ]
        )
    )?;
    let base = prefix.trim_end_matches(['\r', '\n']);
    let mut records = status.split('\0');
    let branch = records.next().unwrap_or_default().trim_start_matches("## ");
    let mut items = vec![];
    let mut staged = std::collections::HashSet::new();
    let mut conflict = false;
    for line in records {
        let Some(full) = line.get(3..) else { continue };
        let Some(path) = full.strip_prefix(base) else {
            continue;
        };
        let code = &line[..2];
        if matches!(code, "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU") {
            items.push(FileChange {
                path: path.into(),
                status: "U".into(),
                revision: FileRevision::Working,
            });
            conflict = true;
            continue;
        }
        if code == "??" {
            items.push(FileChange {
                path: path.into(),
                status: "?".into(),
                revision: FileRevision::Untracked,
            });
            continue;
        }
        if !code.starts_with(' ') {
            staged.insert(full);
            items.push(FileChange {
                path: path.into(),
                status: code[..1].into(),
                revision: FileRevision::Staged,
            });
        }
        if !code.ends_with(' ') {
            items.push(FileChange {
                path: path.into(),
                status: code[1..].into(),
                revision: FileRevision::Working,
            });
        }
    }
    let mut page = WorkspaceChanges {
        branch: branch.into(),
        changes: items,
        blocked: None,
        snapshot: None,
    };
    if conflict {
        page.blocked = Some("Resolve merge conflicts in the terminal before committing.".into())
    } else if !diff.is_empty() {
        let paths: std::collections::HashSet<_> = diff.split('\0').skip(1).step_by(2).collect();
        if paths != staged {
            page.blocked = Some(
                "Some staged changes are hidden here. Review them at the repository root before committing.".into()
            );
        } else {
            page.snapshot = Some(
                Sha256::digest(format!("{}\0{branch}\0{diff}", root.display()))
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect::<String>(),
            );
        }
    }
    Ok(page)
}
async fn reviewed_change<'a>(root: &Path, action: &'a GitAction) -> Result<Vec<&'a str>> {
    let page = changes(root).await?;
    match action {
        GitAction::Commit { message, snapshot } => {
            if let Some(reason) = page.blocked {
                return Err(reason.into());
            }
            if message.trim().is_empty()
                || message.len() > 8000
                || message.contains('\0')
                || page.snapshot.as_deref() != Some(snapshot.as_str())
            {
                return Err(
                    "Staged changes or branch changed. Refresh and review them before committing."
                        .into(),
                );
            }
            Ok(vec!["commit", "--quiet", "-m", message.trim()])
        }
        GitAction::Stage { path } | GitAction::Unstage { path } => {
            let path = path.as_str();
            if path == "." {
                return Err("Refresh and select a file.".into());
            }
            relative(path)?;
            let unstage = matches!(action, GitAction::Unstage { .. });
            let items = page.changes;
            if items.iter().any(|c| c.path == path && c.status == "U") {
                return Err("Resolve this merge conflict in the terminal.".into());
            }
            if items
                .iter()
                .any(|c| c.path.starts_with(&format!("{path}/")))
            {
                return Err(
                    "This path also contains changed files. Review it in the terminal.".into(),
                );
            }
            if path.is_empty()
                || path.split('/').any(|c| c.is_empty() || c == ".")
                || !items
                    .iter()
                    .any(|c| c.path == path && (c.revision == FileRevision::Staged) == unstage)
                || !unstage && root.join(path).is_dir()
            {
                return Err(
                    "This file changed. Refresh the list before updating the index.".into(),
                );
            }
            let lock = git(root, &["rev-parse", "--git-path", "index.lock"]).await?;
            if root.join(lock.trim_end()).exists() {
                return Err(
                    "The Git index is locked. Wait for other Git operations to finish and refresh."
                        .into(),
                );
            }
            if unstage {
                Ok(vec!["reset", "-q", "--", path])
            } else {
                Ok(vec!["add", "--", path])
            }
        }
    }
}
fn files(root: &Path, path: &str) -> Result<Vec<FileEntry>> {
    let mut entries = vec![];
    for e in std::fs::read_dir(checked(root, path)?)? {
        let e = e?;
        let ty = e.file_type()?;
        let name = e.file_name().to_string_lossy().into_owned();
        if !name.eq_ignore_ascii_case(".git") && (ty.is_dir() || ty.is_file()) {
            entries.push(FileEntry {
                name,
                directory: ty.is_dir(),
            })
        }
        if entries.len() >= 30000 {
            break;
        }
    }
    entries.sort_by_key(|e| (!e.directory, e.name.to_lowercase()));
    Ok(entries)
}
async fn checked_root(hub: &Hub, viewer: &mut Viewer, project: &str) -> Result<PathBuf> {
    let root = tokio::fs::canonicalize(project)
        .await
        .map_err(|_| crate::project::UNAVAILABLE)?;
    let workspace = viewer.role.phone().is_some_and(phones::Grant::workspace);
    if workspace {
        check_workspace(hub, &viewer.selected, project, &root).await?;
    }
    viewer.check_connected()?;
    Ok(root)
}

pub(super) async fn apply_git(
    hub: &Hub,
    viewer: &mut Viewer,
    project: &str,
    action: GitAction,
    target: Option<&tuki_protocol::RepositoryTarget>,
) -> Result<Value> {
    let root = checked_root(hub, viewer, project).await?;
    let _guard = git_lock(&root).await?;
    hub.data.lock().await.check_target(project, target)?;
    let args = reviewed_change(&root, &action).await?;
    // The repository can be untracked while Git inspects the index.
    hub.data.lock().await.check_target(project, target)?;
    viewer.check_connected()?;
    git(&root, &args).await?;
    Ok(Value::Null)
}

async fn review_checkout(root: &Path) -> Result<String> {
    let mut checkout = git(
        root,
        &[
            "rev-parse",
            "--absolute-git-dir",
            "--symbolic-full-name",
            "--revs-only",
            "HEAD",
        ],
    )
    .await?;
    // Keep a branch stable across unrelated commits. Git prints a literal HEAD
    // when detached, and no revision at all before the first commit.
    match checkout.lines().nth(1) {
        Some("HEAD") => checkout.push_str(&git(root, &["rev-parse", "--verify", "HEAD"]).await?),
        None => checkout.push_str(&git(root, &["symbolic-ref", "HEAD"]).await?),
        _ => {}
    }
    Ok(checkout)
}

pub(super) async fn query(
    hub: &Hub,
    viewer: &mut Viewer,
    project: &str,
    query: WorkspaceQuery,
) -> Result<WorkspacePage> {
    let root = checked_root(hub, viewer, project).await?;
    let workspace = viewer.role.phone().is_some_and(phones::Grant::workspace);
    let version_only = matches!(query, WorkspaceQuery::DiffVersion { .. });
    let (mut path, revision) = match query {
        WorkspaceQuery::Changes => return changes(&root).await.map(WorkspacePage::Changes),
        WorkspaceQuery::Files { path } => {
            relative(&path)?;
            return tokio::task::spawn_blocking(move || {
                Ok(WorkspacePage::Files {
                    entries: files(&root, &path)?,
                    path,
                })
            })
            .await?;
        }
        WorkspaceQuery::Document { path, revision } => (path, revision),
        WorkspaceQuery::DiffVersion { path, revision } => (path, Some(revision)),
        WorkspaceQuery::Paths => return paths(hub, project, root).await,
    };
    if Path::new(&path).is_absolute() && revision.is_none() {
        let file = tokio::fs::canonicalize(&path)
            .await
            .map_err(|_| "Choose a file inside the project.")?;
        path = file
            .strip_prefix(&root)
            .map_err(|_| "Choose a file inside the project.")?
            .to_string_lossy()
            .replace('\\', "/");
    }
    relative(&path)?;
    if path.is_empty() {
        return Err("Unknown file request".into());
    }
    if let Some(side @ (FileRevision::Working | FileRevision::Staged)) = revision {
        let mut args = vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--full-index",
            "--no-renames",
            "--relative",
            "--ignore-submodules=all",
        ];
        if side == FileRevision::Staged {
            args.push("--cached")
        }
        args.extend(["--", &path]);
        // Hash the same patch the reviewer sees, including complete binary blob IDs.
        let (text, checkout) = tokio::try_join!(git(&root, &args), review_checkout(&root))?;
        let pairing = viewer
            .role
            .phone()
            .map(|grant| grant.access().id)
            .unwrap_or_default();
        let version = if text.is_empty() {
            String::new()
        } else {
            Sha256::new()
                .chain_update(format!(
                    "{pairing}\0{}\0{checkout}\0{path}\0{side:?}\0",
                    root.display()
                ))
                .chain_update(&text)
                .finalize()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect()
        };
        return Ok(if version_only {
            WorkspacePage::DiffVersion { path, version }
        } else {
            WorkspacePage::Document {
                path,
                text,
                version: Some(version),
            }
        });
    }
    if version_only {
        return Err("Select a working or staged diff.".into());
    }
    let text = {
        let file = checked(&root, &path)?;
        if !file.is_file() {
            return Err("Choose a regular file.".into());
        }
        let file = if workspace {
            tokio::fs::File::from_std(
                tokio::task::spawn_blocking(move || project_context::regular(&file))
                    .await?
                    .map_err(|_| "Choose a regular, unlinked file.")?
                    .ok_or("File no longer exists.")?,
            )
        } else {
            tokio::fs::File::open(file).await?
        };
        if !file.metadata().await?.is_file() {
            return Err("Choose a regular file.".into());
        }
        let mut bytes = vec![];
        file.take(LIMIT as u64 + 1).read_to_end(&mut bytes).await?;
        if bytes.len() > LIMIT {
            return Err("Preview supports text files up to 2 MiB.".into());
        }
        if bytes.contains(&0) {
            return Err("Binary files cannot be displayed as text.".into());
        }
        String::from_utf8_lossy(&bytes).into_owned()
    };
    Ok(WorkspacePage::Document {
        path,
        text,
        version: None,
    })
}

async fn paths(hub: &Hub, project: &str, root: PathBuf) -> Result<WorkspacePage> {
    let scratch = hub.data.lock().await.is_scratch(project);
    let listed = if scratch {
        None
    } else {
        git(
            &root,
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
        )
        .await
        .ok()
    };
    tokio::task::spawn_blocking(move || {
        let mut paths = vec![];
        let mut truncated = false;
        if let Some(names) = listed {
            for (i, name) in names.split_terminator('\0').enumerate() {
                if i >= 10000 {
                    truncated = true;
                    break;
                }
                if checked(&root, name).is_ok_and(|p| p.is_file()) {
                    paths.push(name.to_string());
                }
            }
        } else {
            let mut dirs = vec![String::new()];
            let mut visited = 0;
            'scan: while let Some(dir) = dirs.pop() {
                for e in files(&root, &dir)? {
                    visited += 1;
                    if visited > 30000 || paths.len() >= 10000 {
                        truncated = true;
                        break 'scan;
                    }
                    let name = e.name;
                    let path = if dir.is_empty() {
                        name.clone()
                    } else {
                        format!("{dir}/{name}")
                    };
                    if e.directory {
                        if !matches!(
                            name.as_str(),
                            "node_modules"
                                | "target"
                                | "out"
                                | "dist"
                                | "build"
                                | "vendor"
                                | ".next"
                                | ".venv"
                                | ".cache"
                                | "coverage"
                        ) {
                            dirs.push(path)
                        }
                    } else {
                        paths.push(path)
                    }
                }
            }
        }
        paths.sort();
        Ok(WorkspacePage::Paths { paths, truncated })
    })
    .await?
}

async fn check_workspace(hub: &Hub, selected: &str, project: &str, root: &Path) -> Result<()> {
    use tuki_protocol::ProjectFolderKind;
    let data = hub.data.lock().await;
    if data.project_owner(selected)? != project {
        return Err("Select this project's conversation first.".into());
    }
    let managed = data.folder(project).is_some_and(|folder| {
        matches!(
            folder.kind,
            ProjectFolderKind::Managed | ProjectFolderKind::Worktree | ProjectFolderKind::Scratch
        ) && dunce::simplified(root) == dunce::simplified(Path::new(project))
    });
    drop(data);
    // Only a managed folder at its registered location can be inside the
    // profile. A replaced directory must not redirect reads or saves.
    if let Some(dir) = &crate::paths::get().data {
        let profile = tokio::fs::canonicalize(dir).await?;
        if profile.starts_with(root) || (!managed && root.starts_with(profile)) {
            return Err("Choose a project outside the Tuki profile.".into());
        }
    }
    Ok(())
}

pub(in crate::runtime) mod github;
pub(in crate::runtime) mod terminal;
use super::{
    Arc, Duration, HashMap, Hub, Mutex, PathBuf, Result, Viewer, phones, project_context, uuid,
};
use sha2::{Digest, Sha256};
use std::path::{Component, Path};
use tokio::{io::AsyncReadExt, process::Command};
use tuki_protocol::{
    FileChange, FileEntry, FileRevision, GitAction, GitProgress, WorkspaceChanges, WorkspacePage,
    WorkspaceQuery,
};

pub(crate) mod checkpoints;
mod comparison;
mod document;
mod files;
mod preview;
pub(super) mod turns;
pub(super) use document::save_document;
pub(super) use files::file_action;
mod repository;
mod staging;
mod suggestions;
pub(super) use repository::{GIT_JOB_PENDING, GitBusy, git_lock, repository};

const LIMIT: usize = 2 * 1024 * 1024;
fn relative(path: &str) -> Result<&Path> {
    let value = Path::new(path);
    if path.contains('\0')
        || cfg!(windows) && path.contains([':', '\\'])
        || value
            .components()
            .any(|c| !matches!(c,Component::Normal(s) if !s.eq_ignore_ascii_case(".git")))
    {
        let name: String = path
            .rsplit('/')
            .next()
            .unwrap_or_default()
            .chars()
            .take(160)
            .collect();
        return Err(format!("Cannot use {name:?}. Choose a path inside the project.").into());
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
mod git;
pub(super) use git::{git, ls_files};

pub(super) async fn ignored_files(root: &Path, files: &[String]) -> Result<bool> {
    let input = format!("{}\0", files.join("\0"));
    let output = git::execute(
        root,
        &["check-ignore", "--stdin", "-z"],
        Some(input.as_bytes()),
        false,
    )
    .await?;
    Ok(output == input)
}

// Read the whole checkout even when the project starts in a subdirectory.
pub(super) async fn checkout_root(path: &Path) -> Result<PathBuf> {
    let top = git(path, &["--no-lazy-fetch", "rev-parse", "--show-toplevel"]).await?;
    Ok(PathBuf::from(top.trim_end_matches(['\r', '\n'])))
}

pub(super) async fn tracked_index(path: &Path) -> Option<(PathBuf, String)> {
    let root = checkout_root(path).await.ok()?;
    let files = git(
        &root,
        &["--no-lazy-fetch", "ls-files", "-z", "-v", "--cached"],
    )
    .await
    .ok()?;
    Some((root, files))
}

#[derive(serde::Serialize)]
pub(super) enum CheckoutChanges {
    Clean,
    Files,
    Operation(GitProgress),
}

impl CheckoutChanges {
    pub(super) fn dirty(&self) -> bool {
        !matches!(self, Self::Clean)
    }
}

// Callers decide whether ignored files matter. Even an empty status can hide
// edits or a merge resolved entirely with the local version.
pub(super) async fn checkout_changes(root: &Path, changed: bool) -> Result<CheckoutChanges> {
    if let Some(operation) = repository::conflicts::operation(root).await? {
        return Ok(CheckoutChanges::Operation(operation));
    }
    if changed {
        return Ok(CheckoutChanges::Files);
    }
    git::check_index(root).await?;
    Ok(CheckoutChanges::Clean)
}

async fn changes(root: &Path, staging: Option<staging::Scope<'_>>) -> Result<WorkspaceChanges> {
    let (pending, prefix, status, diff) = tokio::join!(
        repository::conflicts::operation(root),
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
                "--ignore-submodules=dirty",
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
    );
    // A concurrent diff outside a repository reports a usage error. Prefer rev-parse's diagnosis.
    let (prefix, status, diff) = (prefix?, status?, diff?);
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
                version: None,
                path: path.into(),
                status: "U".into(),
                revision: FileRevision::Working,
            });
            conflict = true;
            continue;
        }
        if code == "??" {
            items.push(FileChange {
                version: None,
                path: path.into(),
                status: "?".into(),
                revision: FileRevision::Untracked,
            });
            continue;
        }
        if !code.starts_with(' ') {
            staged.insert(full);
            items.push(FileChange {
                version: None,
                path: path.into(),
                status: code[..1].into(),
                revision: FileRevision::Staged,
            });
        }
        if !code.ends_with(' ') {
            items.push(FileChange {
                version: None,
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
    if let Some(operation) = pending?.or(conflict.then_some(GitProgress::Conflicts)) {
        let message = match operation {
            GitProgress::Merge if conflict => {
                "Open Repository on the host to review merge conflicts."
            }
            GitProgress::Merge => {
                "Review staged resolutions and complete the merge in Repository on the host."
            }
            GitProgress::Rebase => {
                "Rebase in progress. Review conflicts in Repository on the host, then check git status before git rebase --continue."
            }
            GitProgress::CherryPick => {
                "Cherry-pick in progress. Review conflicts in Repository on the host, then check git status before git cherry-pick --continue."
            }
            GitProgress::Revert => {
                "Revert in progress. Review conflicts in Repository on the host, then check git status before git revert --continue."
            }
            GitProgress::Apply => "Applying patches. Check git status before git am --continue.",
            GitProgress::Conflicts => {
                "Review conflicts in Repository on the host. After a stash conflict, stage the resolutions and check git status."
            }
        };
        page.blocked = Some(message.into());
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
    } else if page.changes.is_empty()
        && let Err(error) = git::check_index(root).await
    {
        page.blocked = Some(error.to_string());
    }
    if let Some(scope) = staging
        && let Ok(mut versions) = staging::versions(root, &page.changes, base, scope).await
    {
        for row in &mut page.changes {
            if row.revision != FileRevision::Staged {
                row.version = versions.remove(&row.path);
            }
        }
    }
    Ok(page)
}
fn review_change(root: &Path, action: &GitAction, page: &WorkspaceChanges) -> Result<()> {
    match action {
        GitAction::StageAll { .. }
        | GitAction::UnstageAll { .. }
        | GitAction::ReviewDiscard { .. }
        | GitAction::Discard { .. } => unreachable!("handled before single-path review"),
        GitAction::Commit {
            message, snapshot, ..
        } => {
            if message.chars().count() > 8000 {
                return Err("Use a commit message of at most 8,000 characters.".into());
            }
            if let Some(reason) = &page.blocked {
                return Err(reason.clone().into());
            }
            if message.trim().is_empty()
                || message.contains('\0')
                || page.snapshot.as_deref() != Some(snapshot.as_str())
            {
                return Err(
                    "Staged changes or branch changed. Refresh and review them before committing."
                        .into(),
                );
            }
            Ok(())
        }
        GitAction::Stage { path, .. } | GitAction::Unstage { path } => {
            let path = path.as_str();
            if path == "." {
                return Err("Refresh and select a file.".into());
            }
            relative(path)?;
            let unstage = matches!(action, GitAction::Unstage { .. });
            let items = &page.changes;
            if items.iter().any(|c| c.path == path && c.status == "U") {
                return Err(
                    "Review this conflict in Repository on the host before staging.".into(),
                );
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
            Ok(())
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
) -> Result<Option<tuki_protocol::DiscardReview>> {
    let root = checked_root(hub, viewer, project).await?;
    let _guard = git_lock(&root).await?;
    hub.data.lock().await.check_target(project, target)?;
    if matches!(
        action,
        GitAction::StageAll { .. }
            | GitAction::UnstageAll { .. }
            | GitAction::ReviewDiscard { .. }
            | GitAction::Discard { .. }
    ) {
        check_profile(hub, project, &root).await?;
    }
    if matches!(
        action,
        GitAction::ReviewDiscard { .. } | GitAction::Discard { .. }
    ) {
        return files::discard(hub, project, target, &root, action).await;
    }
    let staging = match &action {
        GitAction::Stage { path, version } => Some((
            staging::Scope::One(path),
            std::slice::from_ref(path),
            std::slice::from_ref(version),
        )),
        GitAction::StageAll { paths, versions } => {
            Some((staging::Scope::All, paths.as_slice(), versions.as_slice()))
        }
        _ => None,
    };
    let index = if let Some((_, paths, versions)) = staging {
        Some((staging::Index::lock(&root).await?, paths, versions))
    } else {
        None
    };
    let page = changes(&root, staging.map(|(scope, _, _)| scope)).await?;
    if let GitAction::StageAll { paths, .. } | GitAction::UnstageAll { paths } = &action {
        let unstage = staging.is_none();
        let expected = page
            .changes
            .iter()
            .filter(|row| (row.revision == FileRevision::Staged) == unstage)
            .map(|row| &row.path);
        if paths.is_empty()
            || !expected.eq(paths)
            || page.changes.iter().any(|row| row.status == "U")
        {
            return Err(
                "The file list changed or has conflicts. Refresh before updating the index.".into(),
            );
        }
        for path in paths {
            relative(path)?;
            if path.is_empty()
                || path.split('/').any(|p| p.is_empty() || p == ".")
                || (!unstage && root.join(path).is_dir())
            {
                return Err("Review folders and submodules separately before staging.".into());
            }
        }
    } else {
        review_change(&root, &action, &page)?;
    }
    // The repository can be untracked while Git inspects the index.
    hub.data.lock().await.check_target(project, target)?;
    viewer.check_connected()?;
    if let Some((index, paths, versions)) = index {
        let candidate = index.prepare(&root, paths, versions, &page.changes).await?;
        hub.data.lock().await.check_target(project, target)?;
        viewer.check_connected()?;
        candidate.publish()?;
        return Ok(None);
    }
    match &action {
        GitAction::Unstage { path } => {
            git(&root, &["reset", "-q", "--", path]).await?;
        }
        GitAction::UnstageAll { paths } => {
            let mut input = paths.join("\0").into_bytes();
            input.push(0);
            git::execute(
                &root,
                &[
                    "reset",
                    "-q",
                    "--pathspec-from-file=-",
                    "--pathspec-file-nul",
                ],
                Some(&input),
                false,
            )
            .await?;
        }
        GitAction::Commit { message, .. } => {
            commit(&root, message, viewer.role.phone().is_none()).await?;
        }
        _ => unreachable!("stage and discard already handled"),
    }
    Ok(None)
}

async fn commit(root: &Path, message: &str, details: bool) -> Result<()> {
    git::execute(
        root,
        &["commit", "--quiet", "-m", message.trim()],
        None,
        details,
    )
    .await?;
    Ok(())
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
    let allow_folder = matches!(
        query,
        WorkspaceQuery::Document {
            allow_folder: Some(true),
            revision: None,
            ..
        }
    );
    let (mut path, revision) = match query {
        WorkspaceQuery::Part {
            path,
            offset,
            version,
        } => {
            check_workspace(hub, &viewer.selected, project, &root).await?;
            let page =
                tokio::task::spawn_blocking(move || preview::part(&root, &path, offset, version))
                    .await??;
            viewer.check_connected()?;
            return Ok(page);
        }
        WorkspaceQuery::Archive { path } => {
            check_workspace(hub, &viewer.selected, project, &root).await?;
            let page =
                tokio::task::spawn_blocking(move || preview::archive(&root, &path)).await??;
            viewer.check_connected()?;
            return Ok(page);
        }
        WorkspaceQuery::Locate { path } => {
            check_profile(hub, project, &root).await?;
            let local = viewer.role.phone().is_none();
            let result =
                tokio::task::spawn_blocking(move || preview::locate(&root, &path, local)).await??;
            viewer.check_connected()?;
            return Ok(result);
        }
        WorkspaceQuery::Changes { staging } => {
            let review = staging == Some(true) && (viewer.role.phone().is_none() || workspace);
            return changes(&root, review.then_some(staging::Scope::All))
                .await
                .map(WorkspacePage::Changes);
        }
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
        WorkspaceQuery::Document { path, revision, .. } => (path, revision),
        WorkspaceQuery::DiffVersion { path, revision } => (path, Some(revision)),
        WorkspaceQuery::Paths { search } => {
            return paths(hub, project, root, search.unwrap_or_default()).await;
        }
    };
    if Path::new(&path).is_absolute() && revision.is_none() {
        let file = tokio::fs::canonicalize(&path)
            .await
            .map_err(|_| "Choose a file inside the project.")?;
        path = file
            .strip_prefix(&root)
            .map_err(|_| "Choose a file inside the project.")?
            .to_string_lossy()
            .replace(std::path::MAIN_SEPARATOR, "/");
    }
    relative(&path)?;
    if path.is_empty() && !allow_folder {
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
            "--ignore-submodules=dirty",
        ];
        if side == FileRevision::Staged {
            args.push("--cached")
        }
        args.extend(["--", &path]);
        // Hash the same patch the reviewer sees, including complete binary blob IDs.
        let (patch, checkout) = tokio::try_join!(
            git::bytes(&root, &args, None, false),
            review_checkout(&root)
        )?;
        let raw = String::from_utf8_lossy(&patch);
        let encoded = matches!(raw, std::borrow::Cow::Owned(_));
        let comparison = if encoded || raw.lines().any(|line| line.starts_with("Binary files ")) {
            comparison::preview(&root, &path, side, &raw)
                .await
                .ok()
                .flatten()
        } else {
            None
        };
        let warning = encoded.then(|| {
            if comparison.is_none() {
                "Non-UTF-8 text. No comparison is available. Review both versions in an external tool that supports this encoding.".into()
            } else {
                "Read-only comparison. Non-UTF-8 text may use another encoding.".into()
            }
        });
        let stage_version = if side == FileRevision::Working
            && !version_only
            && (viewer.role.phone().is_none() || workspace)
        {
            staging::working(&root, &path, &raw).await
        } else {
            None
        };
        let text = if comparison.is_some() || encoded {
            String::new()
        } else {
            raw.into_owned()
        };
        let pairing = viewer
            .role
            .phone()
            .map(|grant| grant.access().id)
            .unwrap_or_default();
        let version = if text.is_empty() && comparison.is_none() {
            String::new()
        } else {
            let mut hash = Sha256::new()
                .chain_update(format!(
                    "{pairing}\0{}\0{checkout}\0{path}\0{side:?}\0",
                    root.display()
                ))
                .chain_update(&patch);
            if let Some(preview) = &comparison {
                hash.update(serde_json::to_vec(preview)?);
            }
            files::hex(hash)
        };
        return Ok(if version_only {
            WorkspacePage::DiffVersion { path, version }
        } else {
            WorkspacePage::Document {
                path,
                text,
                version: Some(version),
                stage_version,
                comparison,
                warning,
            }
        });
    }
    let untracked = revision == Some(FileRevision::Untracked);
    if untracked
        && git(
            &root,
            &[
                "ls-files",
                "--others",
                "--exclude-standard",
                "-z",
                "--",
                &path,
            ],
        )
        .await?
            != format!("{path}\0")
    {
        return Err("This file is no longer untracked. Refresh Changes.".into());
    }
    let mut version = None;
    let mut stage_version = None;
    let (text, warning) = {
        let file = checked(&root, &path)?;
        if allow_folder && file.is_dir() {
            let path = path.trim_end_matches('/').to_owned();
            return tokio::task::spawn_blocking(move || {
                Ok(WorkspacePage::Files {
                    entries: files(&root, &path)?,
                    path,
                })
            })
            .await?;
        }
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
        if untracked {
            let pairing = viewer
                .role
                .phone()
                .map(|grant| grant.access().id)
                .unwrap_or_default();
            let checkout = review_checkout(&root).await?;
            let mark = files::hex(
                Sha256::new()
                    .chain_update(format!(
                        "{pairing}\0{}\0{checkout}\0{path}\0untracked",
                        root.display()
                    ))
                    .chain_update(&bytes),
            );
            if version_only {
                return Ok(WorkspacePage::DiffVersion {
                    path,
                    version: mark,
                });
            }
            version = Some(mark);
            stage_version = staging::untracked(&root, &path, &bytes).await?;
            if (bytes.contains(&0) || std::str::from_utf8(&bytes).is_err())
                && let Some(comparison) = comparison::compare(None, Some(&bytes))
            {
                return Ok(WorkspacePage::Document {
                    path,
                    text: String::new(),
                    version,
                    warning: None,
                    stage_version,
                    comparison: Some(comparison),
                });
            }
        }
        if bytes.contains(&0) {
            return Err("Binary files cannot be displayed as text.".into());
        }
        match String::from_utf8(bytes) {
            Ok(text) => (text, None),
            Err(e) => {
                let warning = "Read-only preview. This file is not UTF-8 and some characters may display incorrectly.";
                (
                    String::from_utf8_lossy(e.as_bytes()).into_owned(),
                    Some(warning.into()),
                )
            }
        }
    };
    Ok(WorkspacePage::Document {
        path,
        text,
        version,
        stage_version,
        comparison: None,
        warning,
    })
}

async fn paths(hub: &Hub, project: &str, root: PathBuf, search: String) -> Result<WorkspacePage> {
    if search.len() > 4096 {
        return Err("Shorten the file search.".into());
    }
    let needle = search.to_lowercase();
    let scratch = hub.data.lock().await.is_scratch(project);
    let listed = if scratch {
        None
    } else {
        git::paths(&root, &needle).await?
    };
    tokio::task::spawn_blocking(move || {
        let mut paths = vec![];
        let mut truncated = false;
        if let Some((names, partial)) = listed {
            truncated = partial;
            for name in names {
                if checked(&root, &name).is_ok_and(|p| p.is_file()) {
                    paths.push(name);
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
                    } else if needle.is_empty() || path.to_lowercase().contains(&needle) {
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
    let data = hub.data.lock().await;
    if data.project_owner(selected)? != project {
        return Err("Select this project's conversation first.".into());
    }
    drop(data);
    check_profile(hub, project, root).await
}

async fn check_profile(hub: &Hub, project: &str, root: &Path) -> Result<()> {
    use tuki_protocol::ProjectFolderKind;
    let data = hub.data.lock().await;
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

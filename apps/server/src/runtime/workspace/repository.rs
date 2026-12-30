use super::{Arc, Digest, HashMap, Hub, Mutex, Path, PathBuf, Result, Sha256, git, relative};
use std::sync::{LazyLock, Weak};
use tokio::sync::OwnedMutexGuard;
use tuki_protocol::{GitOperation, GitRemote, RepositoryAction, RepositoryInfo};

tokio::task_local! {
    // An inline request must leave its socket free to cancel the job holding the lock.
    pub(in crate::runtime) static GIT_JOB_PENDING: bool;
}

#[derive(Debug)]
pub(in crate::runtime) struct GitBusy;

impl std::fmt::Display for GitBusy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Wait for Git to finish or cancel the running operation.")
    }
}

impl std::error::Error for GitBusy {}

// Linked checkouts share refs and configuration. Serialize a reviewed write with
// its preflight, without blocking a different repository or the workspace hub.
pub(in crate::runtime) async fn git_lock(root: &Path) -> Result<OwnedMutexGuard<()>> {
    let path = git(
        root,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .await?;
    let key = tokio::fs::canonicalize(path.trim_end_matches(['\r', '\n'])).await?;
    let lock = path_mutex(key).await;
    if GIT_JOB_PENDING
        .try_with(|pending| *pending)
        .unwrap_or(false)
    {
        return lock.try_lock_owned().map_err(|_| GitBusy.into());
    }
    Ok(lock.lock_owned().await)
}

pub(super) async fn lock_path(key: PathBuf) -> OwnedMutexGuard<()> {
    path_mutex(key).await.lock_owned().await
}

async fn path_mutex(key: PathBuf) -> Arc<Mutex<()>> {
    type Locks = Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>;
    static LOCKS: LazyLock<Locks> = LazyLock::new(Mutex::default);
    let mut locks = LOCKS.lock().await;
    locks.retain(|_, lock| lock.strong_count() != 0);
    let slot = locks.entry(key).or_default();
    slot.upgrade().unwrap_or_else(|| {
        let lock = Arc::new(Mutex::new(()));
        *slot = Arc::downgrade(&lock);
        lock
    })
}

fn valid_address(value: &str) -> bool {
    if value.is_empty()
        || value.len() > 4096
        || value.trim() != value
        || value.chars().any(char::is_control)
        || value.contains(['?', '#'])
        || value.starts_with("//")
        || value.starts_with("\\\\")
    {
        return false;
    }
    if Path::new(value).is_absolute() {
        return true;
    }
    if let Some((host, path)) = value.strip_prefix("git@").and_then(|s| s.split_once(':')) {
        return !host.is_empty()
            && !host.starts_with('-')
            && host
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            && !path.is_empty()
            && !path.starts_with('-')
            && !path.contains(':');
    }
    if !(value.starts_with("https://") || value.starts_with("ssh://"))
        || value.contains(['\\', ' '])
    {
        return false;
    }
    reqwest::Url::parse(value).is_ok_and(|url| {
        url.host_str().is_some_and(|host| !host.starts_with('-'))
            && url.password().is_none()
            && (url.username().is_empty() || url.scheme() == "ssh" && url.username() == "git")
            && url.path().len() > 1
    })
}

fn require_address(value: &str) -> Result<()> {
    if !valid_address(value) {
        return Err("Use an HTTPS or SSH repository address without credentials, or an absolute local path.".into());
    }
    Ok(())
}

fn remote_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with(['-', '.'])
        && !name.ends_with('.')
        && !name.contains("..")
        && !name.ends_with(".lock")
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

async fn check_branch(root: &Path, name: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 512
        || name.starts_with('-')
        || matches!(name, "HEAD" | "@")
        || name.chars().any(char::is_control)
        || git(root, &["check-ref-format", &format!("refs/heads/{name}")])
            .await
            .is_err()
    {
        return Err("Choose a valid Git branch name.".into());
    }
    Ok(())
}

pub(super) mod conflicts;
mod history;
mod resolution;
async fn inspect(hub: &Hub, root: &Path) -> Result<RepositoryInfo> {
    let (prefix, status, refs, names) = tokio::try_join!(
        git(root, &["rev-parse", "--show-prefix"]),
        git(
            root,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--no-renames",
                "--untracked-files=normal",
                "--ignore-submodules=none"
            ]
        ),
        git(
            root,
            &[
                "for-each-ref",
                "--sort=refname",
                "--format=%(refname)%00%(objectname)%00%(symref)",
                "refs/heads",
                "refs/remotes"
            ]
        ),
        git(root, &["remote"]),
    )?;
    if !prefix.trim_end_matches(['\r', '\n']).is_empty() {
        return Err("Open the root of this repository to manage branches and remotes.".into());
    }
    let mut hash = Sha256::new();
    hash.update(root.as_os_str().as_encoded_bytes());
    hash.update([0]);
    for section in [&status, &refs, &names] {
        hash.update(section);
        hash.update([0]);
    }
    let mut info = RepositoryInfo {
        snapshot: String::new(),
        merge: None,
        ahead: None,
        behind: None,
        upstream: None,
        head: None,
        branch: None,
        dirty: false,
        branches: vec![],
        tracking: vec![],
        remotes: vec![],
    };
    for line in status.split_terminator('\0') {
        if let Some(branch) = line.strip_prefix("# branch.head ") {
            info.branch = (branch != "(detached)").then(|| branch.into());
        } else if let Some(head) = line.strip_prefix("# branch.oid ") {
            info.head = (head != "(initial)").then(|| head.into());
        } else if let Some(upstream) = line.strip_prefix("# branch.upstream ") {
            info.upstream = Some(upstream.into())
        } else if let Some(counts) = line.strip_prefix("# branch.ab +")
            && let Some((ahead, behind)) = counts.split_once(" -")
        {
            info.ahead = ahead.parse().ok();
            info.behind = behind.parse().ok();
        } else if !line.starts_with("# ") {
            info.dirty = true;
            break;
        }
    }
    for line in refs.lines() {
        let mut record = line.split('\0');
        let name = record.next().unwrap_or_default();
        if record.nth(1) != Some("") {
            continue;
        }
        if let Some(local) = name.strip_prefix("refs/heads/") {
            info.branches.push(local.into());
        } else if let Some(remote) = name.strip_prefix("refs/remotes/") {
            info.tracking.push(remote.into());
        }
    }
    for name in names.lines().filter(|name| remote_name(name)) {
        let fetch_args = ["remote", "get-url", "--all", "--", name];
        let push_args = ["remote", "get-url", "--push", "--all", "--", name];
        let (fetch, push) = tokio::try_join!(git(root, &fetch_args), git(root, &push_args),)?;
        // Never send credential-bearing addresses or multiple destinations to a viewer.
        let mut address = |raw: &str| {
            hash.update(raw);
            hash.update([0]);
            let url = raw.strip_suffix('\n').unwrap_or(raw);
            let url = url.strip_suffix('\r').unwrap_or(url);
            valid_address(url).then(|| url.into())
        };
        info.remotes.push(GitRemote {
            name: name.into(),
            fetch: address(&fetch),
            push: address(&push),
        });
    }
    info.merge = conflicts::pending(hub, root, &status, &mut hash).await?;
    info.snapshot = hash
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(info)
}

async fn update(
    hub: &Hub,
    project: &str,
    target: Option<&tuki_protocol::RepositoryTarget>,
    root: &Path,
    info: &RepositoryInfo,
    operation: GitOperation,
    index: Option<super::staging::Index>,
) -> Result<()> {
    use GitOperation::*;
    let remote = |name: &str| {
        info.remotes
            .iter()
            .find(|r| r.name == name)
            .ok_or("Choose an existing remote.")
    };
    let clean = || {
        if info.dirty {
            Err("Commit local changes and untracked files or move them out of the checkout first.")
        } else {
            Ok(())
        }
    };
    let current = || {
        info.branch
            .as_deref()
            .ok_or("Switch to a local branch first.")
    };
    if info.merge.is_some()
        && !matches!(
            operation,
            CompleteMerge { .. } | AbortMerge | ResolveConflict { .. }
        )
    {
        return Err("Finish the current Git operation or resolve the conflicts first.".into());
    }
    match operation {
        ResolveConflict {
            path,
            choice,
            review,
        } => {
            super::check_profile(hub, project, root).await?;
            let state = info
                .merge
                .as_ref()
                .ok_or("There is no conflict to resolve.")?;
            if !state
                .conflicts
                .iter()
                .any(|file| file.path == path && file.supported)
            {
                return Err("Review this conflict again before resolving it.".into());
            }
            let prepared = resolution::prepare(
                root,
                &path,
                choice,
                &review,
                index.ok_or("Missing index lock.")?,
            )
            .await?;
            hub.data.lock().await.check_target(project, target)?;
            prepared.publish(root, &path).await?;
        }
        Merge { source, .. } => {
            clean()?;
            current()?;
            super::check_profile(hub, project, root).await?;
            let commit = history::resolve(root, info, &source).await?;
            super::git::check_index(root).await?;
            if inspect(hub, root).await?.snapshot != info.snapshot {
                return Err("The branches changed. Review the merge again.".into());
            }
            hub.data.lock().await.check_target(project, target)?;
            hub.merge_reviews.lock().await.remove(root);
            if let Err(error) = super::git::execute(
                root,
                &[
                    "merge",
                    "--ff",
                    "--no-squash",
                    "--commit",
                    "--no-edit",
                    "-m",
                    &format!(
                        "Merge branch '{}'",
                        source.splitn(3, '/').last().unwrap_or(&source)
                    ),
                    "--no-autostash",
                    "--no-overwrite-ignore",
                    "--",
                    &commit,
                ],
                None,
                true,
            )
            .await
            {
                conflicts::remember(hub, root, info.head.as_deref().unwrap_or_default(), &commit)
                    .await;
                if let Some(state) = inspect(hub, root).await?.merge
                    && !state.conflicts.is_empty()
                {
                    return Err("Merge paused with conflicts.".into());
                }
                return Err(error);
            }
        }
        AbortMerge | CompleteMerge { .. } => {
            super::check_profile(hub, project, root).await?;
            let state = info.merge.as_ref().ok_or("There is no merge to finish.")?;
            if matches!(operation, AbortMerge) {
                if !state.can_abort {
                    return Err("This merge changed or started outside Tuki. Save your edits and review it in the terminal.".into());
                }
                git(root, &["merge", "--abort"]).await?;
            } else {
                if !state.ready {
                    return Err(
                        "Resolve conflicts and stage all resolutions before completing the merge."
                            .into(),
                    );
                }
                super::git::check_index(root).await?;
                hub.data.lock().await.check_target(project, target)?;
                if !state.markers.is_empty()
                    && !matches!(
                        operation,
                        CompleteMerge {
                            allow_markers: Some(true),
                            ..
                        }
                    )
                {
                    return Err("Review staged conflict markers before committing.".into());
                }
                super::git::execute(
                    root,
                    &["commit", "--no-edit", "--cleanup=strip", "--quiet"],
                    None,
                    true,
                )
                .await?;
            }
            hub.merge_reviews.lock().await.remove(root);
        }
        Fetch { remote: name, .. } => {
            remote(&name)?
                .fetch
                .as_ref()
                .ok_or("Check the remote fetch address in the terminal.")?;
            let refs = format!("refs/heads/*:refs/remotes/{name}/*");
            git(
                root,
                &[
                    "fetch",
                    "--atomic",
                    "--no-recurse-submodules",
                    "--no-prune",
                    "--no-tags",
                    "--refmap=",
                    "--",
                    &name,
                    &refs,
                ],
            )
            .await
            .map_err(|_| "Fetch failed. Check the remote and your Git credentials.")?;
            hub.data
                .lock()
                .await
                .check_target(project, target)
                .map_err(|e| format!("Fetched remote branches. {e}"))?;
        }
        Pull { remote: name, .. } => {
            super::check_profile(hub, project, root).await?;
            clean()?;
            super::git::check_index(root).await?;
            let branch = current()?;
            let prefix = format!("{name}/");
            let upstream = info
                .upstream
                .as_deref()
                .and_then(|s| s.strip_prefix(&prefix))
                .ok_or("Select the upstream remote before pulling.")?;
            let address = remote(&name)?
                .fetch
                .as_ref()
                .ok_or("Check the fetch address.")?;
            check_branch(root, upstream).await?;
            let reference = format!("refs/remotes/{name}/{upstream}");
            let source = format!("refs/heads/{upstream}:{reference}");
            hub.data.lock().await.check_target(project, target)?;
            git(
                root,
                &[
                    "fetch",
                    "--atomic",
                    "--no-recurse-submodules",
                    "--no-tags",
                    "--refmap=",
                    "--",
                    &name,
                    &source,
                ],
            )
            .await
            .map_err(|_| "Fetch failed. Review the upstream before pulling.")?;
            let reviewed: Result<String> = async {
                let commit = git(root, &["rev-parse", "--verify", &reference]).await?;
                let updated = inspect(hub, root).await?;
                if updated.dirty
                    || updated.merge.is_some()
                    || updated.branch.as_deref() != Some(branch)
                    || updated.head != info.head
                    || updated.upstream != info.upstream
                    || !updated
                        .remotes
                        .iter()
                        .any(|r| r.name == name && r.fetch.as_ref() == Some(address))
                {
                    return Err(
                        "The checkout changed during fetch. Review it before pulling.".into(),
                    );
                }
                super::git::check_index(root).await?;
                hub.data.lock().await.check_target(project, target)?;
                Ok(commit)
            }
            .await;
            let commit = reviewed.map_err(|e| format!("Fetched upstream without merging. {e}"))?;
            git(
                root,
                &[
                    "merge",
                    "--ff-only",
                    "--no-autostash",
                    "--no-overwrite-ignore",
                    "--",
                    commit.trim(),
                ],
            )
            .await
            .map_err(|_| "Fetched upstream. Cannot fast-forward safely. Review the upstream branch in History before merging.")?;
        }
        Push { remote: name, .. } => {
            remote(&name)?
                .push
                .as_ref()
                .ok_or("Check the remote push address in the terminal.")?;
            let branch = current()?;
            check_branch(root, branch).await?;
            if info.head.is_none() {
                return Err("Create a commit before publishing this branch.".into());
            }
            let refs = format!("refs/heads/{branch}:refs/heads/{branch}");
            super::git::execute(
                root,
                &[
                    "push",
                    "--no-force",
                    "--no-follow-tags",
                    "--recurse-submodules=no",
                    "--set-upstream",
                    "--",
                    &name,
                    &refs,
                ],
                None,
                true,
            )
            .await?;
        }
        CreateBranch { name, from } => {
            check_branch(root, &name).await?;
            let start = if from == "HEAD" && info.head.is_some() {
                "HEAD".to_owned()
            } else if info.tracking.contains(&from) {
                clean()?;
                format!("refs/remotes/{from}")
            } else {
                return Err("Choose HEAD or a fetched remote branch.".into());
            };
            git(
                root,
                &[
                    "switch",
                    "--no-overwrite-ignore",
                    "--no-recurse-submodules",
                    "-c",
                    &name,
                    "--",
                    &start,
                ],
            )
            .await
            .map_err(|_| "Cannot create this branch. Check for conflicting names or files.")?;
        }
        SwitchBranch { name } => {
            check_branch(root, &name).await?;
            clean()?;
            if !info.branches.contains(&name) {
                return Err("Choose an existing local branch.".into());
            }
            git(root, &["switch", "--no-overwrite-ignore", "--no-recurse-submodules", "--no-guess", "--", &name]).await
                .map_err(|_| "Cannot switch branches. Check for conflicting files or another checkout of this branch.")?;
        }
        RenameBranch { name } => {
            check_branch(root, &name).await?;
            git(root, &["branch", "-m", "--", current()?, &name]).await?;
        }
        DeleteBranch { name } => {
            check_branch(root, &name).await?;
            if !info.branches.contains(&name) || name == current()? {
                return Err("Choose another local branch.".into());
            }
            git(
                root,
                &[
                    "merge-base",
                    "--is-ancestor",
                    &format!("refs/heads/{name}"),
                    "HEAD",
                ],
            )
            .await
            .map_err(|_| "Only branches merged into the current branch can be deleted.")?;
            git(root, &["branch", "-d", "--", &name]).await.map_err(
                |_| "Check that this branch is merged upstream and no longer checked out.",
            )?;
        }
        AddRemote { name, url } => {
            if !remote_name(&name) {
                return Err(
                    "Use letters, numbers, dashes, underscores or dots in the remote name.".into(),
                );
            }
            require_address(&url)?;
            git(root, &["remote", "add", "--", &name, &url]).await?;
        }
        SetRemote { name, url } => {
            remote(&name)?;
            require_address(&url)?;
            git(root, &["remote", "set-url", "--", &name, &url]).await?;
        }
        RemoveRemote { name } => {
            remote(&name)?;
            git(root, &["remote", "remove", "--", &name]).await?;
        }
    }
    Ok(())
}

// The job can be dropped while reserving the name or running Git. Only ever
// remove an empty folder, even if someone adds files during a failed clone.
struct CloneReservation(Option<PathBuf>);

impl Drop for CloneReservation {
    fn drop(&mut self) {
        if let Some(folder) = self.0.take() {
            let _ = std::fs::remove_dir(folder);
        }
    }
}

pub(in crate::runtime) async fn repository(
    hub: &Hub,
    project: &str,
    action: RepositoryAction,
    target: Option<&tuki_protocol::RepositoryTarget>,
) -> Result<tuki_protocol::RepositoryReply> {
    use tuki_protocol::RepositoryReply;
    let root = &tokio::fs::canonicalize(project).await?;
    match action {
        RepositoryAction::Initialize => {
            super::check_profile(hub, project, root).await?;
            let _guard = lock_path(root.clone()).await;
            hub.data.lock().await.check_target(project, target)?;
            if root.join(".git").try_exists()?
                || git(root, &["rev-parse", "--git-dir"]).await.is_ok()
            {
                return Err("This folder already belongs to a Git repository.".into());
            }
            git(root, &["init", "--quiet", "--template="]).await?;
            hub.refresh_branch(project).await;
            Ok(RepositoryReply::Initialize(()))
        }
        RepositoryAction::Inspect => Ok(RepositoryReply::Inspect(Box::new(
            inspect(hub, root).await?,
        ))),
        RepositoryAction::ConflictPreview { path } => {
            super::check_profile(hub, project, root).await?;
            let preview = resolution::preview(root, path).await?;
            Ok(RepositoryReply::ConflictPreview(Box::new(preview)))
        }
        RepositoryAction::History {
            commit,
            snapshot,
            source,
            incoming,
            skip,
            path,
        } => {
            let info = inspect(hub, root).await?;
            if info.snapshot != snapshot {
                return Err("The repository changed. Refresh before reviewing.".into());
            }
            let result = history::read(root, &info, source, incoming, skip, path, commit).await?;
            if inspect(hub, root).await?.snapshot != snapshot {
                return Err(
                    "The repository changed during comparison. Refresh to try again.".into(),
                );
            }
            Ok(RepositoryReply::History(Box::new(result)))
        }
        RepositoryAction::Clone { url, folder, .. } => {
            require_address(&url)?;
            if folder.is_empty()
                || folder.len() > 180
                || folder.contains(['/', '\\', ':'])
                || folder.trim() != folder
                || folder.ends_with('.')
                || folder.chars().any(char::is_control)
                || relative(&folder).is_err()
            {
                return Err("Choose a new folder name inside this project.".into());
            }
            // Reserve the name atomically. Git itself accepts existing empty folders.
            hub.data.lock().await.check_target(project, target)?;
            let destination = root.join(&folder);
            let mut reservation = tokio::task::spawn_blocking(move || {
                std::fs::create_dir(&destination).map(|()| CloneReservation(Some(destination)))
            })
            .await?
            .map_err(|_| "Choose a new folder. This name is taken or unavailable.")?;
            hub.data.lock().await.check_target(project, target)?;
            git(
                root,
                &[
                    "clone",
                    "--no-local",
                    "--no-recurse-submodules",
                    "--",
                    &url,
                    &folder,
                ],
            )
            .await
            .map_err(
                |_| "Clone failed. Check the address and access. Any nonempty folder was kept.",
            )?;
            reservation.0 = None;
            hub.data
                .lock()
                .await
                .check_target(project, target)
                .map_err(|e| format!("Repository cloned. Check the destination folder. {e}"))?;
            Ok(RepositoryReply::Clone(
                Path::new(project)
                    .join(folder)
                    .to_string_lossy()
                    .into_owned(),
            ))
        }
        RepositoryAction::Update {
            snapshot,
            operation,
        } => {
            let _guard = git_lock(root).await?;
            // Take the document lock after the Git lock, as checkpoint restore does.
            // Keep saves out of the gap between fingerprinting and replacing a file.
            let reservation = if let GitOperation::ResolveConflict { path, .. } = &operation {
                let local = relative(path).map_err(|_| "Select a conflict in this checkout.")?;
                Some((
                    lock_path(root.join(local)).await,
                    super::staging::Index::lock(root).await?,
                ))
            } else {
                None
            };
            let info = inspect(hub, root).await?;
            if info.snapshot != snapshot {
                return Err("The repository changed. Refresh and review the action again.".into());
            }
            hub.data.lock().await.check_target(project, target)?;
            let (_document, index) = reservation.unzip();
            update(hub, project, target, root, &info, operation, index).await?;
            hub.refresh_branch(project).await;
            Ok(RepositoryReply::Update(()))
        }
    }
}

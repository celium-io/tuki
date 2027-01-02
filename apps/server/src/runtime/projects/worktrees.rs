//! A checkout shares its project's context, never a running agent or its grants.
use crate::runtime::{
    Arc, BindWorktree, Data, HashMap, Hub, PathBuf, Result, Thread, Value, agent_tools, json, now,
    projects, string, tracked, uuid, workspace,
};
use std::{collections::HashSet, path::Path};
use tuki_protocol::{WorktreeBase, WorktreeInfo, WorktreeList, WorktreeMode, WorktreeTarget};
use workspace::{CheckoutChanges, git, git_lock};

mod draft;
pub(in crate::runtime) use draft::DraftOwner;
mod identity;
mod include;
pub(in crate::runtime) use identity::RepositoryIdentity;

const CHANGED: &str = "The worktree or branch changed. Refresh and review it again.";

pub(crate) fn check_proposal(
    proposal: &tuki_protocol::WorktreeProposal,
) -> std::result::Result<(), &'static str> {
    for hint in [&proposal.branch, &proposal.base].into_iter().flatten() {
        if hint.is_empty()
            || hint.len() > 240
            || hint.starts_with('-')
            || hint.contains(char::is_control)
        {
            return Err("Invalid branch or base for a worktree.");
        }
    }
    Ok(())
}

pub(in crate::runtime) async fn check_task_refs(
    root: &str,
    branch: &str,
    base: &str,
) -> Result<()> {
    let path = Path::new(root);
    if base != "HEAD" {
        git(path, &["check-ref-format", &format!("refs/heads/{base}")])
            .await
            .map_err(|_| CHANGED)?;
    }
    check_branch(path, branch).await
}

// A Git ref cannot also be a directory for another ref. Use the checkout's
// case setting, since different volumes on one computer can behave differently.
fn branch_conflicts(existing: &str, requested: &str, ignore_case: bool) -> bool {
    existing.split('/').zip(requested.split('/')).all(|(a, b)| {
        if a == b || !ignore_case {
            return a == b;
        }
        let mapper = icu_casemap::CaseMapper::new();
        mapper.fold_string(a) == mapper.fold_string(b)
    })
}

async fn ref_setting(path: &Path, key: &str) -> Result<bool> {
    let value = git(
        path,
        &["config", "--bool", "--default", "false", "--get", key],
    )
    .await?;
    Ok(value.trim() == "true")
}

// APFS compares canonically equivalent names even when Git preserves the spelling.
fn ref_key(name: &str, normalize: bool) -> std::borrow::Cow<'_, str> {
    if normalize {
        icu_normalizer::ComposingNormalizer::new_nfc().normalize(name)
    } else {
        name.into()
    }
}

async fn unused_branch(path: &Path, branch: &str, list: &WorktreeList) -> Result<String> {
    check_branch(path, branch).await?;
    let ignore_case = ref_setting(path, "core.ignorecase").await?;
    let normalize = cfg!(target_os = "macos");
    let key = ref_key(branch, normalize);
    if list
        .bases
        .iter()
        .filter_map(|b| b.name.strip_prefix("refs/heads/"))
        .any(|name| branch_conflicts(&ref_key(name, normalize), &key, ignore_case))
    {
        return Err("Choose a valid, unused branch name.".into());
    }
    // Creation, rollback and the receipt must use the worker Git's actual spelling.
    if key != branch && ref_setting(path, "core.precomposeunicode").await? {
        return Ok(key.into_owned());
    }
    Ok(branch.to_owned())
}

#[test]
fn canonical_ref_comparison_checks_both_prefix_directions_and_preserves_siblings() {
    let conflicts = |a: &str, b: &str, normalize| {
        branch_conflicts(&ref_key(a, normalize), &ref_key(b, normalize), false)
    };
    let composed = "caf\u{e9}";
    for other in ["cafe\u{301}", "cafe\u{301}/review"] {
        assert!(conflicts(composed, other, true));
        assert!(conflicts(other, composed, true));
        assert!(!conflicts(composed, other, false));
        assert!(!conflicts(other, composed, false));
    }
    assert!(!conflicts(composed, "cafe\u{301}-old", true));
}

#[test]
fn branch_conflicts_follow_the_repository_case_setting() {
    for (existing, requested) in [
        ("Trial", "trial"),
        ("Straße", "STRASSE/review"),
        ("ΟΣ/review", "ος"),
        ("Guides", "guides/trails"),
        ("Notes/trails", "notes"),
    ] {
        assert!(branch_conflicts(existing, requested, true));
        assert!(!branch_conflicts(existing, requested, false));
    }
    for ignore_case in [false, true] {
        assert!(branch_conflicts("notes", "notes", ignore_case));
        assert!(branch_conflicts("notes/trails", "notes", ignore_case));
        assert!(branch_conflicts("notes", "notes/trails", ignore_case));
        assert!(!branch_conflicts("notes-old", "notes", ignore_case));
        assert!(!branch_conflicts(
            "notes/trails",
            "notes/paths",
            ignore_case
        ));
    }
}

async fn check_branch(path: &Path, branch: &str) -> Result<()> {
    if branch.is_empty()
        || branch.len() > 240
        || branch.starts_with('-')
        || branch == "HEAD"
        || git(path, &["check-ref-format", &format!("refs/heads/{branch}")])
            .await
            .is_err()
    {
        return Err("Choose a valid, unused branch name.".into());
    }
    Ok(())
}

pub(in crate::runtime) fn worktree_definitions() -> Vec<Value> {
    [
        (
            "worktree_list",
            "List linked checkouts and branches of this session's Git repository.",
        ),
        (
            "worktree_status",
            "Inspect this session's own Git checkout, branch, commit and dirty state.",
        ),
    ]
    .into_iter()
    .map(|(name, description)| {
        json!({
            "name":name, "description":description, "inputSchema":{
                "type":"object","properties":{},"additionalProperties":false
            }
        })
    })
    .collect()
}

impl agent_tools::Caller {
    pub(in crate::runtime) async fn worktree_tool(
        &self,
        hub: &Arc<Hub>,
        name: &str,
    ) -> Result<Value> {
        let source = {
            let d = hub.data.lock().await;
            let root = &self.live_thread(&d)?.meta.workspace;
            d.worktree_project(root)?;
            root.clone()
        };
        let path = Path::new(&source);
        let result = if name == "worktree_list" {
            let list = inventory(path).await?;
            let rows = list.checkouts.into_iter().map(|r| json!({
                "checkout":r.target, "current":r.current, "locked":r.locked, "missing":r.missing,
            })).collect::<Vec<_>>();
            json!({"checkouts":rows, "bases":list.bases})
        } else {
            let current = checkouts(path)
                .await?
                .into_iter()
                .find(|r| r.current)
                .ok_or(CHANGED)?;
            let dirty = !git(path, &["status", "--porcelain", "-z"])
                .await?
                .is_empty();
            json!({"checkout":current.target,"locked":current.locked,"dirty":dirty})
        };
        self.live_thread(&*hub.data.lock().await)?;
        Ok(result)
    }
}

fn native(path: &str) -> String {
    if cfg!(windows) {
        path.replace('/', "\\")
    } else {
        path.into()
    }
}

async fn checkouts(root: &Path) -> Result<Vec<WorktreeInfo>> {
    let (list, top) = tokio::try_join!(
        git(root, &["worktree", "list", "--porcelain", "-z"]),
        git(root, &["rev-parse", "--show-toplevel"])
    )
    .map_err(|_| "Open a Git repository to manage worktrees.")?;
    let top = native(top.trim_end_matches(['\r', '\n']));
    let mut rows = Vec::new();
    for record in list.split("\0\0").filter(|record| !record.is_empty()) {
        let mut lines = record.split('\0');
        let path = native(
            lines
                .next()
                .and_then(|s| s.strip_prefix("worktree "))
                .ok_or("Missing worktree path.")?,
        );
        let mut row = WorktreeInfo {
            current: path == top,
            target: WorktreeTarget {
                path,
                branch: None,
                head: String::new(),
            },
            locked: false,
            missing: false,
            managed: false,
            in_use: false,
            removal_blocker: None,
        };
        for line in lines {
            if let Some(head) = line.strip_prefix("HEAD ") {
                row.target.head = head.into();
            } else if let Some(branch) = line.strip_prefix("branch refs/heads/") {
                row.target.branch = Some(branch.into());
            } else if line.starts_with("locked") {
                row.locked = true;
            } else if line.starts_with("prunable") || line == "bare" {
                row.missing = true;
            }
        }
        rows.push(row);
    }
    if !rows.iter().any(|row| row.current) {
        return Err("Cannot identify the current checkout.".into());
    }
    Ok(rows)
}

async fn require_root(path: &Path, rows: &[WorktreeInfo]) -> Result<()> {
    // Git expands Windows short names. Keep the registered project ID,
    // but require the agent's directory to resolve to the checkout root.
    let current = rows.iter().find(|row| row.current).ok_or(CHANGED)?;
    let (project, checkout) = tokio::try_join!(
        tokio::fs::canonicalize(path),
        tokio::fs::canonicalize(&current.target.path)
    )?;
    if project != checkout {
        return Err("Start isolated agents from the repository root.".into());
    }

    Ok(())
}

pub(in crate::runtime) async fn require_source(root: &Path) -> Result<()> {
    require_root(root, &checkouts(root).await?).await
}

pub(in crate::runtime) async fn can_host(root: &Path, branch: &str) -> Result<()> {
    let list = inventory(root).await?;
    require_root(root, &list.checkouts).await?;
    unused_branch(root, branch, &list).await.map(|_| ())
}

async fn inventory(root: &Path) -> Result<WorktreeList> {
    let checkouts = checkouts(root).await?;
    let mut bases = Vec::new();
    if let Some(row) = checkouts.iter().find(|r| r.current) {
        let commit = &row.target.head;
        if !commit.chars().all(|c| c == '0') {
            bases.push(WorktreeBase {
                name: "HEAD".into(),
                commit: commit.clone(),
            });
        }
    }
    let refs = git(
        root,
        &[
            "for-each-ref",
            "--format=%(objectname)%09%(refname)",
            "refs/heads/",
            "refs/remotes/",
        ],
    )
    .await?;
    for line in refs.lines() {
        let (commit, name) = line.split_once('\t').ok_or("Invalid Git branch.")?;
        bases.push(WorktreeBase {
            name: name.into(),
            commit: commit.into(),
        });
    }
    Ok(WorktreeList {
        bases,
        checkouts,
        can_move_draft: false,
    })
}

fn can_move(t: &Thread) -> bool {
    (t.live.is_none() || t.can_abandon())
        && t.unsent_draft()
        && t.outbox.queue.is_empty()
        && t.meta.fields["pendingSession"].is_null()
        && (t.meta.fields["sessionId"].is_null() || t.can_abandon())
        && t.meta.fields["setup"].is_null()
}

fn inside(root: &str, project: &str) -> bool {
    if cfg!(windows) {
        Path::new(&project.to_lowercase()).starts_with(root.to_lowercase())
    } else {
        Path::new(project).starts_with(root)
    }
}

fn in_checkout(root: &str, folder: &str, resolved: &HashMap<String, PathBuf>) -> bool {
    inside(root, folder)
        || resolved
            .get(root)
            .zip(resolved.get(folder))
            .is_some_and(|(dir, path)| path.starts_with(dir))
}

impl Data {
    pub(in crate::runtime) async fn save_checkout(
        &mut self,
        store: &crate::runtime::Store,
        id: &str,
        meta: Value,
        created_from: Option<(&str, Option<&str>)>,
        branch: Option<&str>,
        outbox: Option<Value>,
    ) -> Result<()> {
        let root = string(&meta["workspace"])?;
        let source = &self.threads[id];
        self.check_removal(&root)?;
        if self.removed_folder(&root) {
            return Err("Reopen the project that owns this checkout first.".into());
        }
        let project_id = if self.folder(&root).is_some() {
            if created_from.is_some() {
                return Err(CHANGED.into());
            }
            self.worktree_project(&root)?
        } else {
            self.worktree_project(&source.meta.workspace)?
        }
        .to_owned();
        // A new checkout gets a local copy of hook definitions only. Reviews
        // never follow a branch or a draft to another working directory.
        let mut preferences = None;
        if let Some((parent, include_grant)) = created_from {
            let hooks = self
                .local_actions(parent)?
                .into_iter()
                .filter(|a| a.hook.is_some())
                .collect::<Vec<_>>();
            if !hooks.is_empty() || include_grant.is_some() {
                let mut next = self.preferences.clone();
                if !hooks.is_empty() {
                    next["projectActions"][&root] = json!(hooks);
                }
                if let Some(grant) = include_grant {
                    next["worktreeIncludes"][parent] = json!(grant);
                }
                preferences = Some(next);
            }
        }
        store
            .run(BindWorktree {
                project_id: project_id.clone(),
                preferences: preferences.clone(),
                thread: meta,
                created: created_from.is_some(),
                outbox,
                entries: vec![],
                profile: vec![],
            })
            .await?;
        if let Some(next) = preferences {
            self.preferences = next;
        }
        if created_from.is_some() {
            self.managed_worktrees.insert(root.clone());
        }
        if !self.projects.contains(&root) {
            self.register_worktree(&root, &project_id, branch);
            self.projects.push(root);
        }
        Ok(())
    }

    pub(in crate::runtime) fn worktree_project(&self, root: &str) -> Result<&str> {
        self.folder(root)
            .and_then(|folder| folder.id.as_deref())
            .ok_or_else(|| "Turn this conversation into a project to use Git worktrees.".into())
    }

    pub(in crate::runtime) fn check_removal(&self, project: &str) -> Result<()> {
        if self.removing_worktree.as_deref().is_some_and(|root| {
            inside(root, project) || !self.projects.iter().any(|p| p == project)
        }) {
            return Err("This worktree is being removed.".into());
        }
        Ok(())
    }

    pub(in crate::runtime) fn source(&self, source: Source<'_>) -> Result<&Thread> {
        let Source {
            selected,
            id,
            root,
            tracked_id,
        } = source;
        if self.repository_root(id, tracked_id)? != root {
            return Err(CHANGED.into());
        }
        self.threads
            .get(id)
            .filter(|t| {
                selected == id
                    && (tracked_id.is_none() || !t.meta.fields["worktreeProposal"].is_object())
                    && t.meta.fields["archived"] != true
                    && t.meta.fields["sideChat"] != true
            })
            .ok_or_else(|| CHANGED.into())
    }

    pub(in crate::runtime) fn action_in_use(&self, directory: &Path) -> bool {
        self.active_actions.iter().any(|(root, path)| {
            path.upgrade()
                .is_some_and(|path| Path::new(root) == directory || path.starts_with(directory))
        })
    }

    pub(in crate::runtime) fn check_checkout_setup(
        &self,
        root: &str,
        resolved: &HashMap<String, PathBuf>,
    ) -> Result<()> {
        self.check_setup_removal(|folder| in_checkout(root, folder, resolved))
    }

    fn checkout_dependency(
        &self,
        root: &str,
        resolved: &HashMap<String, PathBuf>,
    ) -> Option<&'static str> {
        if self.owns_other_folders(root)
            || self
                .projects
                .iter()
                .any(|p| p != root && in_checkout(root, p, resolved))
        {
            Some("Another project folder depends on this checkout.")
        } else if self
            .removed_roots()
            .any(|folder| in_checkout(root, folder, resolved))
        {
            Some(
                "A removed project still uses this folder. Reopen it in Settings to review its threads.",
            )
        } else if resolved
            .get(root)
            .is_some_and(|path| self.action_in_use(path))
        {
            Some("A project action is running in this checkout.")
        } else if self
            .threads
            .values()
            .any(|t| inside(root, &t.meta.workspace))
        {
            Some("A thread still uses this checkout. Check archived threads too.")
        } else if self.workflows.values().any(|w| inside(root, &w.root)) {
            Some("A workflow still uses this checkout.")
        } else if self.schedules.values().any(|s| inside(root, &s.spec.root)) {
            Some("A scheduled task still uses this checkout.")
        } else {
            None
        }
    }
}

#[derive(Clone, Copy)]
pub(in crate::runtime) struct Source<'a> {
    pub selected: &'a str,
    pub id: &'a str,
    pub root: &'a str,
    pub tracked_id: Option<&'a str>,
}

impl Source<'_> {
    async fn validate(&self, hub: &Hub) -> Result<String> {
        let project_id = {
            let d = hub.data.lock().await;
            let thread = d.source(*self)?;
            // A tracked repository supplies the Git refs, not the project context.
            d.worktree_project(&thread.meta.workspace)?.to_owned()
        };
        if self.tracked_id.is_some() {
            tracked::validate_repository(self.root).await?;
        }
        Ok(project_id)
    }
}

// Serialize Git changes from validation through registration or cleanup.
pub(in crate::runtime) struct NewWorktree<'a> {
    guard: Option<tokio::sync::OwnedMutexGuard<()>>,
    repository: Option<&'a RepositoryIdentity>,
    root: &'a Path,
    pub(in crate::runtime) branch: String,
    commit: String,
    pub(in crate::runtime) path: String,
    pub(in crate::runtime) project_id: String,
}

impl<'a> NewWorktree<'a> {
    pub(in crate::runtime) async fn prepare(
        root: &'a str,
        project_id: String,
        branch: &str,
        base: &str,
        reviewed: Option<&str>,
    ) -> Result<Self> {
        Self::prepare_at(root, project_id, branch, Some(base), reviewed, None).await
    }

    pub(in crate::runtime) async fn from_current(
        root: &'a str,
        project_id: String,
        branch: &str,
    ) -> Result<Self> {
        Self::prepare_at(root, project_id, branch, None, None, None).await
    }

    pub(in crate::runtime) async fn pinned(
        root: &'a str,
        project_id: String,
        branch: &str,
        commit: &str,
    ) -> Result<Self> {
        Self::prepare_at(root, project_id, branch, None, Some(commit), None).await
    }

    async fn prepare_at(
        root: &'a str,
        project_id: String,
        branch: &str,
        base: Option<&str>,
        reviewed: Option<&str>,
        destination: Option<String>,
    ) -> Result<Self> {
        let path = Path::new(root);
        let guard = git_lock(path).await?;
        let list = inventory(path).await?;
        if reviewed.is_none() || base.is_none() {
            require_root(path, &list.checkouts).await?;
        }
        // A viewer supplies the exact ref and commit it reviewed. Agents may
        // also name an unambiguous local or remote branch, never a revision expression.
        let commit = if let Some(base) = base {
            let mut bases = list.bases.iter().filter(|b| {
                b.name == base
                    || (reviewed.is_none()
                        && (b.name.strip_prefix("refs/heads/") == Some(base)
                            || b.name.strip_prefix("refs/remotes/") == Some(base)))
            });
            let commit = &bases.next().ok_or(CHANGED)?.commit;
            if bases.next().is_some() || reviewed.is_some_and(|expected| expected != commit) {
                return Err(CHANGED.into());
            }
            commit.as_str()
        } else if let Some(sha) = reviewed {
            if !matches!(sha.len(), 40 | 64) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(CHANGED.into());
            }
            // Fetch only from this project's configured remote. Never use a peer's URL or ref.
            let verify = ["cat-file", "-t", sha];
            if git(path, &verify).await.is_err() {
                git(
                    path,
                    &[
                        "fetch",
                        "--no-tags",
                        "--no-write-fetch-head",
                        "--no-recurse-submodules",
                        "origin",
                        sha,
                    ],
                )
                .await?;
            }
            if git(path, &verify).await?.trim() != "commit" {
                return Err(CHANGED.into());
            }
            sha
        } else {
            &list
                .checkouts
                .iter()
                .find(|row| row.current)
                .ok_or(CHANGED)?
                .target
                .head
        };
        let branch = unused_branch(path, branch, &list).await?;
        let (project_id, parent) = tokio::task::spawn_blocking(move || {
            let parent = match destination {
                Some(folder) => draft::worktrees_dir(Path::new(&folder))?,
                None => projects::worktrees_dir(&project_id)?,
            };
            Result::Ok((project_id, parent))
        })
        .await??;
        let parent_path = parent.to_str().ok_or("Invalid worktree path.")?;
        if list
            .checkouts
            .iter()
            .any(|row| inside(&row.target.path, parent_path))
        {
            return Err("Keep managed worktrees outside the repository.".into());
        }
        let slug: String = branch
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .take(28)
            .collect();
        let destination = parent.join(format!("tuki-{slug}-{}", &uuid()[..12]));
        Ok(Self {
            guard: Some(guard),
            repository: None,
            project_id,
            root: path,
            branch,
            commit: commit.to_owned(),
            path: destination
                .to_str()
                .ok_or("Invalid worktree path.")?
                .to_owned(),
        })
    }

    pub(in crate::runtime) fn bind_repository(&mut self, repository: &'a RepositoryIdentity) {
        self.repository = Some(repository);
    }

    async fn check_repository(&self) -> Result<()> {
        if let Some(identity) = self.repository {
            identity.check(self.root).await?;
        }
        Ok(())
    }

    pub(in crate::runtime) async fn add(&self) -> Result<()> {
        self.check_repository().await?;
        // Create the branch separately so a failed checkout can only roll
        // back a ref we know we created, even if another process raced us.
        git(
            self.root,
            &["branch", "--no-track", "--", &self.branch, &self.commit],
        )
        .await?;
        self.check_repository().await?;
        let result = git(
            self.root,
            &["worktree", "add", "--", &self.path, &self.branch],
        )
        .await;
        self.finish(result.map(|_| ())).await
    }

    async fn rollback(&self) -> Result<()> {
        self.check_repository().await?;
        if self.guard.is_none() {
            return Err(CHANGED.into());
        }
        let rows = checkouts(self.root).await?;
        for row in rows {
            if row.target.path == self.path {
                if row.current
                    || row.locked
                    || row.missing
                    || row.target.branch.as_deref() != Some(self.branch.as_str())
                    || row.target.head != self.commit
                {
                    return Err(CHANGED.into());
                }
                if let Some(repository) = self.repository {
                    repository.check_checkout(&self.path).await?;
                    self.verify_target().await?;
                }
                if matches!(
                    remove_checkout(self.root, &row.target).await?,
                    Removal::Incomplete
                ) {
                    return Err("Git could not finish removing the checkout.".into());
                }
            } else if row.target.branch.as_deref() == Some(self.branch.as_str()) {
                return Err(CHANGED.into());
            }
        }
        self.check_repository().await?;
        let reference = format!("refs/heads/{}", self.branch);
        git(
            self.root,
            &["update-ref", "--no-deref", "-d", &reference, &self.commit],
        )
        .await?;
        Ok(())
    }

    pub(in crate::runtime) async fn finish<T>(&self, result: Result<T>) -> Result<T> {
        if let Err(error) = &result
            && let Err(cleanup) = self.rollback().await
        {
            return Err(format!(
                "{error} Check branch {} and {} before cleanup. {cleanup}",
                self.branch, self.path
            )
            .into());
        }
        result
    }
}

enum Removal {
    Complete,
    Incomplete,
}

async fn require_removable(root: &Path, target: &WorktreeTarget) -> Result<()> {
    if !checkouts(root).await?.iter().skip(1).any(|row| {
        row.target == *target
            && !row.current
            && !row.locked
            && !row.missing
            && row.target.branch.is_some()
    }) {
        return Err(CHANGED.into());
    }
    Ok(())
}

async fn remove_checkout(root: &Path, target: &WorktreeTarget) -> Result<Removal> {
    let path = target.path.as_str();
    // Git can unregister a checkout even if Windows refused to delete one file.
    #[cfg(windows)]
    {
        require_clean(path).await?;
        require_delete_access(path).await?;
    }
    // A build or branch switch can finish while Windows checks the files.
    // Git's own removal check does not include ignored output.
    require_removable(root, target).await?;
    require_clean(path).await?;
    if let Err(error) = git(root, &["worktree", "remove", "--", path]).await {
        // A late lock can still interrupt Git. A leftover gitdir file can
        // list a prunable entry even after the checkout itself is gone.
        if let Some(row) = checkouts(root)
            .await?
            .iter()
            .find(|row| row.target.path == path)
            && (!row.missing || tokio::fs::try_exists(path).await?)
        {
            return Err(error);
        }
        return Ok(Removal::Incomplete);
    }
    Ok(Removal::Complete)
}

async fn checkout_changes(path: &str) -> Result<CheckoutChanges> {
    let root = Path::new(path);
    let status = git(
        root,
        &[
            "status",
            "--porcelain",
            "-z",
            "--ignored=matching",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )
    .await
    .map_err(|_| "Could not check this checkout for local changes.")?;
    workspace::checkout_changes(root, !status.is_empty()).await
}

pub(in crate::runtime) async fn has_local_files(path: &str) -> Result<bool> {
    Ok(checkout_changes(path).await?.dirty())
}

async fn primary_branch(root: &Path) -> Option<String> {
    // A partial .git directory isn't a checkout. Never discover a parent branch.
    let dir = root.join(".git");
    if !tokio::fs::symlink_metadata(&dir).await.ok()?.is_dir()
        || !tokio::fs::symlink_metadata(dir.join("HEAD"))
            .await
            .ok()?
            .is_file()
    {
        return None;
    }
    // A background Git process with the project as its working directory
    // blocks moving or removing that folder on Windows, even after restart.
    let name = git(
        Path::new("."),
        &["--git-dir", dir.to_str()?, "branch", "--show-current"],
    )
    .await
    .ok()?;
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

#[tokio::test]
async fn a_partial_git_directory_does_not_inherit_the_parent_branch() {
    let root = std::env::temp_dir().join(uuid());
    let child = root.join("child");
    std::fs::create_dir_all(child.join(".git")).unwrap();
    git(&root, &["init", "--quiet", "-b", "parent"])
        .await
        .unwrap();
    let parent = primary_branch(&root).await;
    let nested = primary_branch(&child).await;
    std::fs::remove_dir_all(root).unwrap();
    assert_eq!(parent.as_deref(), Some("parent"));
    assert_eq!(nested, None);
}

// A checkout can already belong to an independent project or use an alias.
// A .git file also occurs in submodules, so confirm against Git's linked rows.
pub(in crate::runtime) async fn checkout_branch(root: &str, registered: bool) -> Option<String> {
    let path = Path::new(root);
    if !registered && !tokio::fs::metadata(path.join(".git")).await.ok()?.is_file() {
        return None;
    }
    let row = checkouts(path)
        .await
        .ok()?
        .into_iter()
        .skip(usize::from(!registered))
        .find(|r| r.current)?;
    Some(row.target.branch.unwrap_or_else(|| "Detached HEAD".into()))
}

async fn checkout_access(path: &str) -> Result<()> {
    let dir = git(Path::new(path), &["rev-parse", "--absolute-git-dir"])
        .await
        .map_err(|_| "Could not check the checkout’s Git metadata.")?;
    if tokio::fs::try_exists(Path::new(dir.trim_end_matches(['\r', '\n'])).join("modules")).await? {
        return Err("Git cannot remove this checkout because it has submodule metadata.".into());
    }
    #[cfg(windows)]
    require_delete_access(path).await?;
    Ok(())
}

async fn require_clean(path: &str) -> Result<()> {
    match checkout_changes(path).await? {
        CheckoutChanges::Clean => Ok(()),
        CheckoutChanges::Files => {
            Err("Uncommitted changes, untracked files or ignored files are present.".into())
        }
        CheckoutChanges::Operation(_) => {
            Err("Finish the Git operation in this checkout before removing it.".into())
        }
    }
}

#[cfg(windows)]
async fn require_delete_access(path: &str) -> Result<()> {
    let root = PathBuf::from(path);
    tokio::task::spawn_blocking(move || check_delete_access(root))
        .await?
        .map_err(|_| {
            "Close files and programs using this checkout, check its permissions and try again."
                .into()
        })
}

#[cfg(windows)]
fn check_delete_access(root: PathBuf) -> std::io::Result<()> {
    use std::fs::{self, OpenOptions};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};

    // Request DELETE without marking anything for deletion. Probe directories
    // and links themselves, never the contents of a junction or symbolic link.
    let mut probe = OpenOptions::new();
    probe
        .access_mode(0x0001_0000)
        .custom_flags(0x0200_0000 | 0x0020_0000); // BACKUP_SEMANTICS | OPEN_REPARSE_POINT
    let mut pending = vec![root];
    while let Some(path) = pending.pop() {
        let file = probe.open(&path)?;
        let metadata = file.metadata()?;
        if metadata.is_dir() && metadata.file_attributes() & 0x400 == 0 {
            for entry in fs::read_dir(path)? {
                pending.push(entry?.path());
            }
        }
    }
    Ok(())
}

impl Hub {
    fn startup_blocker(&self, root: &str) -> Option<&'static str> {
        (self.app.workspace == Path::new(root)).then_some(
            "Tuki started in this checkout. Restart Tuki in another folder to remove it.",
        )
    }

    // Existing profiles may have registered a symlink, a junction or a path
    // containing "..". Resolve projects without holding the workspace mutex.
    pub(in crate::runtime) async fn resolved_projects(
        &self,
    ) -> Result<(Vec<String>, HashMap<String, PathBuf>)> {
        // A restored thread can still refer to a folder whose project was closed.
        // Resolve these paths too, without registering them or granting access.
        let (projects, mut paths) = {
            let data = self.data.lock().await;
            let paths: HashSet<_> = data
                .setup_directories()
                .chain(data.removed_roots())
                .map(str::to_owned)
                .collect();
            (data.projects.clone(), paths)
        };
        Ok(tokio::task::spawn_blocking(move || {
            paths.extend(projects.iter().cloned());
            let resolved = paths
                .into_iter()
                .filter_map(|root| std::fs::canonicalize(&root).ok().map(|dir| (root, dir)))
                .collect();
            (projects, resolved)
        })
        .await?)
    }

    // Read each saved checkout once in the background. Never block profile
    // startup or run Git while rendering viewer snapshots.
    pub(in crate::runtime) fn refresh_worktree_branches(
        self: &Arc<Self>,
        d: &Data,
        root: Option<&str>,
    ) {
        let project = root.and_then(|p| d.folder(p)).and_then(|f| f.id.as_deref());
        let roots: Vec<_> = d
            .folders
            .iter()
            .filter(|f| f.id.is_some() && (root.is_none() || f.id.as_deref() == project))
            .map(|f| f.root.clone())
            .collect();
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            for root in roots {
                let Some(hub) = weak.upgrade() else { break };
                hub.refresh_branch(&root).await;
            }
        });
    }

    pub(in crate::runtime) async fn refresh_branch(&self, root: &str) {
        if self.require_folder(root).await.is_err() {
            return;
        }
        let (previous, primary, registered) = {
            let d = self.data.lock().await;
            let Some(folder) = d.folder(root) else {
                return;
            };
            (
                d.worktree_branches.get(root).cloned(),
                d.primary_branches.get(root).cloned(),
                folder.kind == tuki_protocol::ProjectFolderKind::Worktree,
            )
        };
        let Some(branch) = checkout_branch(root, registered).await else {
            if registered || previous.is_some() {
                return;
            }
            let branch = primary_branch(Path::new(root)).await;
            let mut d = self.data.lock().await;
            if d.folder(root).is_some()
                && !d.is_worktree(root)
                && d.primary_branches.get(root) == primary.as_ref()
            {
                if let Some(name) = branch {
                    d.primary_branches.insert(root.into(), name);
                } else {
                    d.primary_branches.remove(root);
                }
            }
            return;
        };
        let mut d = self.data.lock().await;
        if d.folder(root).is_some()
            && d.worktree_branches.get(root) == previous.as_ref()
            && previous.as_ref() != Some(&branch)
        {
            d.worktree_branches.insert(root.into(), branch);
            self.notify();
        }
    }

    pub(in crate::runtime) async fn list_worktrees(
        &self,
        source: Source<'_>,
    ) -> Result<WorktreeList> {
        let root = source.root;
        source.validate(self).await?;
        let mut list = inventory(Path::new(root)).await?;
        let (_, resolved) = self.resolved_projects().await?;
        // Git lists physical paths. A registered project may use a junction,
        // a short name or a path containing "..". Keep its original identity.
        let mut branches = HashMap::new();
        for row in &list.checkouts {
            if let Ok(dir) = tokio::fs::canonicalize(&row.target.path).await {
                branches.insert(dir, row.target.branch.as_deref().unwrap_or("Detached HEAD"));
            }
        }
        {
            let mut d = self.data.lock().await;
            list.can_move_draft = can_move(d.source(source)?);
            for (root, saved) in &mut d.worktree_branches {
                if let Some(&branch) = resolved.get(root).and_then(|dir| branches.get(dir))
                    && saved != branch
                {
                    *saved = branch.into();
                    self.notify();
                }
            }
            for row in &mut list.checkouts {
                let path = &row.target.path;
                row.managed = d.managed_worktrees.contains(path);
                let dependency = d
                    .check_checkout_setup(path, &resolved)
                    .err()
                    .map(|e| e.to_string())
                    .or_else(|| self.startup_blocker(path).map(String::from))
                    .or_else(|| d.checkout_dependency(path, &resolved).map(String::from));
                row.in_use = dependency.is_some();
                if row.managed {
                    row.removal_blocker = if row.current {
                        Some("Switch to another checkout first.".into())
                    } else if row.missing {
                        Some("The checkout folder is missing.".into())
                    } else if row.locked {
                        Some("Git has locked this checkout.".into())
                    } else if row.target.branch.is_none() {
                        Some("This checkout has a detached HEAD.".into())
                    } else {
                        dependency
                    };
                }
            }
        }
        for row in list
            .checkouts
            .iter_mut()
            .filter(|r| r.managed && !r.current && !r.missing && !r.locked)
        {
            if let Err(error) = require_clean(&row.target.path).await {
                row.removal_blocker = Some(match row.removal_blocker.take() {
                    Some(reason) => format!("{reason} {error}"),
                    None => error.to_string(),
                });
            } else if row.removal_blocker.is_none() {
                row.removal_blocker = checkout_access(&row.target.path)
                    .await
                    .err()
                    .map(|e| e.to_string());
            }
        }
        Ok(list)
    }

    pub(in crate::runtime) async fn create_worktree(
        &self,
        source: Source<'_>,
        branch: &str,
        base: WorktreeBase,
        mode: WorktreeMode,
    ) -> Result<String> {
        let Source { root, id, .. } = source;
        let project_id = source.validate(self).await?;
        let checkout =
            NewWorktree::prepare(root, project_id, branch, &base.name, Some(&base.commit)).await?;
        let check = |d: &Data| -> Result<()> {
            let t = d.source(source)?;
            if d.worktree_project(&t.meta.workspace)? != checkout.project_id {
                return Err(CHANGED.into());
            }
            if matches!(mode, WorktreeMode::MoveDraft) && !can_move(t)
                || !matches!(mode, WorktreeMode::MoveDraft)
                    && t.meta.fields["worktreeProposal"].is_object()
            {
                return Err(
                    "This draft changed. Review the thread and choose its worktree again.".into(),
                );
            }
            Ok(())
        };
        check(&*self.data.lock().await)?;
        checkout.add().await?;
        let result = async {
            let mut d = self.data.lock().await;
            check(&d)?;
            self.bind_worktree(
                &mut d,
                id,
                checkout.path.clone(),
                mode,
                Some((root, None)),
                Some(&checkout.branch),
            )
            .await
        }
        .await;
        checkout.finish(result).await
    }

    pub(in crate::runtime) async fn open_worktree(
        &self,
        source: Source<'_>,
        target: WorktreeTarget,
    ) -> Result<String> {
        let Source { root, id, .. } = source;
        let path = Path::new(root);
        source.validate(self).await?;
        let _guard = git_lock(path).await?;
        let rows = checkouts(path).await?;
        if !rows
            .iter()
            .any(|row| row.target == target && !row.current && !row.missing)
            || !tokio::fs::metadata(&target.path)
                .await
                .is_ok_and(|m| m.is_dir())
        {
            return Err(CHANGED.into());
        }
        // A registered checkout may use an alias, including a Windows short path.
        // Keep its exact identity and permissions instead of assigning it twice.
        let linked = rows.iter().skip(1).any(|r| r.target.path == target.path);
        let physical = tokio::fs::canonicalize(&target.path).await?;
        let (registered, resolved) = self.resolved_projects().await?;
        let root = if registered.contains(&target.path) {
            target.path
        } else if let Some(alias) = registered
            .iter()
            .find(|p| resolved.get(*p) == Some(&physical))
        {
            alias.clone()
        } else {
            // A Git listing alone must not expose private managed directories.
            projects::external_path(&target.path).await?;
            target.path
        };
        let mut d = self.data.lock().await;
        if d.projects != registered
            || d.removed_roots()
                .any(|folder| folder == root || resolved.get(folder) == Some(&physical))
        {
            return Err(CHANGED.into());
        }
        if d.source(source)?.meta.fields["worktreeProposal"].is_object() {
            return Err("Create a new worktree to isolate this draft.".into());
        }
        let result = self
            .bind_worktree(
                &mut d,
                id,
                root.clone(),
                WorktreeMode::Child,
                None,
                target.branch.as_deref(),
            )
            .await?;
        if linked {
            d.worktree_branches.insert(
                root,
                target.branch.unwrap_or_else(|| "Detached HEAD".into()),
            );
        }
        Ok(result)
    }

    async fn bind_worktree(
        &self,
        d: &mut Data,
        id: &str,
        root: String,
        mode: WorktreeMode,
        created_from: Option<(&str, Option<&str>)>,
        branch: Option<&str>,
    ) -> Result<String> {
        let source = &d.threads[id];
        let mut meta = if matches!(mode, WorktreeMode::MoveDraft) {
            let mut meta = json!(source.meta);
            for key in [
                "sessionId",
                "canFork",
                "canTitle",
                "canList",
                "worktreeProposal",
                "newWorktree",
            ] {
                meta.as_object_mut().unwrap().remove(key);
            }
            meta
        } else {
            let mut child = d.new_thread(
                source.meta.workspace.clone(),
                Some(source.meta.provider.clone()),
                json!({"parentId":id}),
            )?;
            if matches!(mode, WorktreeMode::Continue) {
                child.meta.draft = source.continuation_draft(true);
            }
            json!(child.meta)
        };
        meta["workspace"] = json!(root);
        meta["updated"] = json!(now());
        let new_id = string(&meta["id"])?;
        let next = Thread::new(meta.clone(), Vec::new(), Value::Null)?;
        d.save_checkout(&self.store, id, meta, created_from, branch, None)
            .await?;
        if matches!(mode, WorktreeMode::MoveDraft) {
            let t = d.thread(id)?;
            t.disconnect();
            t.meta = next.meta;
        } else {
            d.threads.insert(new_id.clone(), next);
        }
        Ok(new_id)
    }

    pub(in crate::runtime) async fn cleanup_root(
        &self,
        source: Source<'_>,
        target: &WorktreeTarget,
    ) -> Result<HashMap<String, PathBuf>> {
        source.validate(self).await?;
        let rows = checkouts(Path::new(source.root)).await?;
        let (_, resolved) = self.resolved_projects().await?;
        let d = self.data.lock().await;
        d.source(source)?;
        d.check(&target.path)?;
        if !rows
            .iter()
            .skip(1)
            .any(|row| row.target == *target && !row.current && !row.locked && !row.missing)
            || !d.managed_worktrees.contains(&target.path)
            || d.checkout_dependency(&target.path, &resolved).is_some()
        {
            return Err(CHANGED.into());
        }
        Ok(resolved)
    }

    pub(in crate::runtime) async fn remove_worktree(
        &self,
        source: Source<'_>,
        target: WorktreeTarget,
    ) -> Result<()> {
        let root = source.root;
        let path = Path::new(root);
        source.validate(self).await?;
        let _guard = git_lock(path).await?;
        require_removable(path, &target).await?;
        let (projects, resolved) = self.resolved_projects().await?;
        {
            let mut d = self.data.lock().await;
            d.source(source)?;
            if d.projects != projects
                || !resolved.contains_key(&target.path)
                || !d.managed_worktrees.contains(&target.path)
            {
                return Err(CHANGED.into());
            }
            if let Some(reason) = self.startup_blocker(&target.path) {
                return Err(reason.into());
            }
            d.check_checkout_setup(&target.path, &resolved)?;
            if d.removing_worktree.is_some()
                || d.checkout_dependency(&target.path, &resolved).is_some()
            {
                return Err(
                    "Worktree in use. Wait for running actions and move or delete linked threads, schedules and workflows first.".into(),
                );
            }
            d.removing_worktree = Some(target.path.clone());
        }
        let result = remove_checkout(path, &target).await;
        let mut d = self.data.lock().await;
        d.removing_worktree = None;
        let removal = result?;
        d.unregister_project(&self.store, &target.path, true)
            .await?;
        if matches!(removal, Removal::Incomplete) {
            self.notify();
            return Err("Git could not finish removing the checkout. Refresh worktrees and check the folder and Git metadata for leftovers.".into());
        }
        Ok(())
    }
}

//! The profile stores definitions only. Reviews are scoped to this server and checkout.
use crate::runtime::{
    Arc, Data, Hub, PathBuf, Result, Store, Viewer,
    jobs::{self, Ticket},
    json, terminal, uuid, workflows, workspace, worktrees,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use tokio::{fs, io::AsyncReadExt};
use tuki_protocol::{
    ProjectAction, ProjectActionCommand, ProjectActions, WorktreeHook, WorktreeTarget,
};

mod verification;

const CHANGED: &str = "Project actions or checkout changed. Refresh and review again.";
const LIMIT: u64 = 64 * 1024;
const UNATTENDED: &str = "unattendedActions";

/// A sentence written by Tuki. A workflow can save it in its history, unlike
/// errors that may carry Git or file system output.
#[derive(Debug)]
pub(in crate::runtime) struct Blocked(pub String);

impl std::fmt::Display for Blocked {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Blocked {}

/// A standing permission for workflows and explicitly included setup hooks. The token identifies one approval,
/// so revoking and allowing again cannot release an action that already waits.
#[derive(Clone, Serialize, Deserialize)]
struct Grant {
    #[serde(default)]
    setup: bool,
    token: String,
    scope: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    actions: Vec<ProjectAction>,
}

pub(in crate::runtime) struct Review {
    digest: [u8; 32],
    revision: String,
    trusted: HashMap<String, String>,
}

pub(in crate::runtime) fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}

fn readable(c: char) -> bool {
    !c.is_control()
        && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

fn validate(actions: &[ProjectAction]) -> Result<()> {
    if actions.len() > 32 {
        return Err("Keep at most 32 actions per project.".into());
    }
    let mut ids = HashSet::new();
    let readable = |text: &str| !text.trim().is_empty() && text.chars().all(readable);
    for (index, action) in actions.iter().enumerate() {
        let place = index + 1;
        if !valid_id(&action.id) || !ids.insert(&action.id) {
            return Err(format!(
                "Action {place}: Use a unique action ID of up to 64 letters, digits, dashes or underscores."
            )
            .into());
        }
        if !readable(&action.label)
            || action.label.len() > 80
            || !readable(&action.command)
            || action.command.len() > 4096
        {
            return Err(format!(
                "Action {place}: Use a single visible line for the label and command (80 and 4096 bytes maximum)."
            )
            .into());
        }
        if let Some(preview) = &action.preview {
            let valid = preview.len() <= 2048
                && readable(preview)
                && reqwest::Url::parse(preview).is_ok_and(|url| {
                    matches!(url.scheme(), "http" | "https")
                        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.port().is_some_and(|port| port != 0)
                        && url.query().is_none()
                        && url.fragment().is_none()
                });
            if !valid {
                return Err(format!("Action {place}: Use a loopback HTTP(S) preview with an explicit port and no credentials, query or fragment.").into());
            }
        }
    }
    Ok(())
}

// A branch can introduce a shared ID that already exists locally. Keep the
// catalog readable so the user can remove local actions one at a time.
fn duplicate(shared: &[ProjectAction], local: &[ProjectAction]) -> Option<String> {
    local
        .iter()
        .find(|a| shared.iter().any(|b| a.id == b.id))
        .map(|action| format!(
            "The action ID ‘{}’ must be unique. Delete the local action or change its ID in tuki.json.",
            action.id
        ))
}

fn conflict(shared: &[ProjectAction], local: &[ProjectAction]) -> Option<String> {
    if let Some(found) = duplicate(shared, local) {
        return Some(found);
    }
    (shared.len() + local.len() > 32)
        .then(|| "Delete local actions or edit tuki.json to keep at most 32 actions.".into())
}

struct Definitions {
    directory: PathBuf,
    shared: Vec<ProjectAction>,
    // The file exists but none of its commands can be trusted to mean what it says.
    problem: Option<String>,
    digest: [u8; 32],
    // The checkout and branch, without its commit or file times.
    scope: Sha256,
    // Keep Tuki checkout changes serialized through validation and process creation.
    _guard: Option<tokio::sync::OwnedMutexGuard<()>>,
}

async fn load(root: &str) -> Result<Definitions> {
    read_definitions(root, false).await
}

async fn read_definitions(root: &str, locked: bool) -> Result<Definitions> {
    let path = fs::canonicalize(root)
        .await
        .map_err(|_| Blocked("Project folder is missing.".into()))?;
    let meta = fs::metadata(&path).await?;
    if !meta.is_dir() {
        return Err("Project folder is missing.".into());
    }
    let mut hash = Sha256::new();
    hash.update(path.as_os_str().as_encoded_bytes());
    hash.update(format!("{:?}", meta.created().ok()));
    let mut scope = hash.clone();
    let mut guard = None;
    for dir in path.ancestors() {
        if fs::try_exists(dir.join(".git")).await? {
            if !locked {
                guard = Some(workspace::git_lock(&path).await?);
            }
            break;
        }
    }
    if guard.is_some() || locked {
        let git = workspace::git;
        let head = git(
            &path,
            &["rev-parse", "--path-format=absolute", "--git-path", "HEAD"],
        )
        .await?;
        let head = path.join(head.trim_end());
        let meta = fs::symlink_metadata(&head).await?;
        if !meta.is_file() || meta.len() > 4096 {
            return Err("Cannot verify this checkout.".into());
        }
        hash.update(fs::read(&head).await?);
        hash.update(format!("{:?}", meta.modified()?));
        let commit = git(&path, &["rev-parse", "--verify", "HEAD"]).await;
        let branch = git(&path, &["symbolic-ref", "HEAD"]).await;
        // A detached checkout has no branch to approve, so its commit stands in.
        match (&branch, &commit) {
            (Ok(branch), _) => scope.update(branch),
            (_, Ok(commit)) => scope.update(commit),
            _ => return Err("Cannot verify this checkout.".into()),
        }
        if let Ok(commit) = commit {
            hash.update(commit);
        }
    }
    let file = path.join("tuki.json");
    let meta = match fs::symlink_metadata(&file).await {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Definitions {
                directory: path,
                shared: vec![],
                problem: None,
                digest: hash.finalize().into(),
                scope,
                _guard: guard,
            });
        }
        Err(err) => return Err(err.into()),
    };
    hash.update(format!("{:?}{}", meta.modified()?, meta.len()));
    if !meta.is_file() || meta.len() > LIMIT || fs::canonicalize(&file).await? != file {
        return Ok(Definitions {
            directory: path,
            shared: vec![],
            problem: Some(
                "tuki.json must be a regular file of at most 64 KiB in the project root.".into(),
            ),
            digest: hash.finalize().into(),
            scope,
            _guard: guard,
        });
    }
    let mut bytes = Vec::new();
    fs::File::open(&file)
        .await?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .await?;
    if bytes.len() as u64 > LIMIT {
        return Err("tuki.json exceeds 64 KiB.".into());
    }
    hash.update(&bytes);
    let (shared, problem) = match serde_json::from_slice::<File>(&bytes) {
        Ok(config) => {
            let problem = validate(&config.actions)
                .err()
                .map(|error| format!("tuki.json: {error}"));
            (config.actions, problem)
        }
        Err(error) => (vec![], Some(parse_problem(&error))),
    };
    Ok(Definitions {
        directory: path,
        shared,
        problem,
        digest: hash.finalize().into(),
        scope,
        _guard: guard,
    })
}

// The parser can quote the file. Keep one short visible line.
fn parse_problem(error: &serde_json::Error) -> String {
    let text = error.to_string();
    let detail = text.split(" at line ").next().unwrap_or_default();
    let detail: String = detail
        .chars()
        .map(|c| if readable(c) { c } else { '?' })
        .take(160)
        .collect();
    format!(
        "tuki.json, line {}, column {}: {detail}.",
        error.line(),
        error.column()
    )
}

// Identify one definition in one place. Editing a neighbour or committing other
// work leaves it alone. A shared and a local action never stand in for each other.
fn grant_scope(scope: &Sha256, shared: bool, action: &ProjectAction) -> Result<String> {
    let digest = scope
        .clone()
        .chain_update([0, u8::from(shared)])
        .chain_update(serde_json::to_vec(action)?)
        .finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

impl Data {
    pub(in crate::runtime) fn local_actions(&self, root: &str) -> Result<Vec<ProjectAction>> {
        let value = &self.preferences["projectActions"][root];
        if value.is_null() {
            return Ok(vec![]);
        }
        serde_json::from_value(value.clone()).map_err(|_| "Invalid local project actions.".into())
    }

    fn unattended(&self, root: &str) -> HashMap<String, Grant> {
        serde_json::from_value(self.preferences[UNATTENDED][root].clone()).unwrap_or_default()
    }

    async fn set_unattended(
        &mut self,
        store: &Store,
        root: &str,
        id: &str,
        grant: Option<Grant>,
    ) -> Result<()> {
        let mut grants = self.unattended(root);
        let changed = match grant {
            Some(grant) => {
                grants.insert(id.to_owned(), grant);
                true
            }
            None => grants.remove(id).is_some(),
        };
        if changed {
            let mut prefs = self.preferences.clone();
            prefs[UNATTENDED][root] = json!(grants);
            self.save_preferences(store, prefs).await?;
        }
        Ok(())
    }

    fn catalog(&mut self, root: &str, files: &Definitions) -> Result<ProjectActions> {
        self.check(root)?;
        let local = self.local_actions(root)?;
        if let Err(err) = validate(&local) {
            self.action_reviews.remove(root);
            return Err(err);
        }
        // An unreadable list offers nothing to run. An ID it shares with a local
        // action is still ambiguous, so that conflict keeps blocking.
        let (shared, conflict) = if files.problem.is_some() {
            (vec![], duplicate(&files.shared, &local))
        } else {
            (files.shared.clone(), conflict(&files.shared, &local))
        };
        let grants = self.unattended(root);
        let mut unattended = Vec::new();
        for (own, list) in [(true, &shared), (false, &local)] {
            for action in list {
                if let Some(grant) = grants.get(&action.id)
                    && grant.scope == grant_scope(&files.scope, own, action)?
                {
                    unattended.push(action.id.clone());
                }
            }
        }
        // Include approvals whose action is missing here, so someone can end them.
        let mut unattended_changed: Vec<_> = grants
            .into_keys()
            .filter(|id| !unattended.contains(id))
            .collect();
        unattended_changed.sort_unstable();
        let digest: [u8; 32] = Sha256::new()
            .chain_update(files.digest)
            .chain_update(serde_json::to_vec(&local)?)
            .finalize()
            .into();
        let review = self
            .action_reviews
            .entry(root.to_owned())
            .or_insert_with(|| Review {
                digest,
                revision: uuid(),
                trusted: HashMap::new(),
            });
        if review.digest != digest {
            review.digest = digest;
            review.revision = uuid();
            review.trusted.clear();
        }
        Ok(ProjectActions {
            revision: review.revision.clone(),
            conflict,
            problem: files.problem.clone(),
            shared,
            local,
            trusted: review.trusted.keys().cloned().collect(),
            unattended,
            unattended_changed,
        })
    }
}

#[derive(Clone, Copy)]
pub(in crate::runtime) struct Owner<'a> {
    pub source: worktrees::Source<'a>,
    pub checkout: Option<&'a WorktreeTarget>,
}

enum Launch {
    Started(terminal::Run),
    Waiting(Ticket, String),
}

#[derive(Clone, Copy)]
enum Caller<'a> {
    Viewer(
        Owner<'a>,
        Option<&'a str>,
        &'a str,
        Option<&'a tuki_protocol::VerificationTarget>,
    ),
    Workflow(&'a workflows::ActionRun),
}

impl Owner<'_> {
    fn check(&self, d: &Data, root: &str) -> Result<()> {
        let worktrees::Source {
            selected,
            id,
            root: source,
            tracked_id,
        } = self.source;
        d.check_project(source)?;
        if selected != id || d.repository_root(id, tracked_id)? != source {
            return Err(CHANGED.into());
        }
        if d.threads[id].meta.fields["worktreeProposal"].is_object() {
            return Err("Create the proposed worktree before using project actions.".into());
        }
        match self.checkout {
            Some(target) if target.path == root && d.managed_worktrees.contains(root) => Ok(()),
            None if root == source && tracked_id.is_none() => Ok(()),
            _ => Err(CHANGED.into()),
        }
    }
}

impl Hub {
    async fn action_files(&self, root: &str) -> Result<Definitions> {
        self.data.lock().await.check(root)?;
        let result = load(root).await;
        // Contention defers validation. Only a failed read invalidates the shared review.
        if result
            .as_ref()
            .is_err_and(|error| !error.is::<workspace::GitBusy>())
        {
            self.data.lock().await.action_reviews.remove(root);
        }
        result
    }

    // A cleanup hook can also run through Project actions or a workflow. Check the
    // resolved folder and its children, keeping project IDs intact for saved setups.
    async fn action_state(
        &self,
        root: &str,
        files: &Definitions,
        grant_or_run: Option<&str>,
    ) -> Result<tokio::sync::MutexGuard<'_, Data>> {
        let data = self.data.lock().await;
        let Some(id) = grant_or_run else {
            return Ok(data);
        };
        if !files
            .shared
            .iter()
            .chain(&data.local_actions(root)?)
            .any(|a| a.id == id && a.hook == Some(WorktreeHook::Cleanup))
        {
            return Ok(data);
        }
        drop(data);
        let (projects, resolved) = self.resolved_projects().await?;
        let data = self.data.lock().await;
        if data.projects != projects || resolved.get(root) != Some(&files.directory) {
            return Err(CHANGED.into());
        }
        data.check_checkout_setup(root, &resolved)
            .map_err(|error| Blocked(error.to_string()))?;
        Ok(data)
    }

    /// Both callers need an existing review. A workflow can also use a standing
    /// permission. It must still own the running checkpoint after every check.
    pub(in crate::runtime) async fn run_project_action(
        self: &Arc<Self>,
        root: &str,
        id: &str,
        job: &workflows::ActionRun,
    ) -> Result<terminal::Run> {
        let caller = Caller::Workflow(job);
        let launch = self.prepare_action(root, id, caller, None).await?;
        match launch {
            Launch::Started(run) => Ok(run),
            Launch::Waiting(mut ticket, grant) => {
                // Only interrupt the slot wait. Polling a second data.lock() while
                // validation is already in the mutex queue could block both forever.
                let mut changed = self.changed.subscribe();
                let mut shutdown = self.app.shutdown.clone();
                loop {
                    if !job.current(&*self.data.lock().await, root, id) || *shutdown.borrow() {
                        return Err("Workflow is no longer active.".into());
                    }
                    tokio::select! {
                        _ = shutdown.changed() => return Err("Server shutting down.".into()),
                        _ = changed.changed() => {},
                        ready = ticket.wait() => {ready?; break;}
                    }
                }
                self.start_action(root, id, caller, ticket, grant).await
            }
        }
    }

    pub(in crate::runtime) async fn resume_action(
        self: &Arc<Self>,
        terminal_id: &str,
        pending: terminal::PendingAction,
    ) -> Result<terminal::Run> {
        let source = worktrees::Source {
            selected: &pending.thread,
            id: &pending.thread,
            root: &pending.project,
            tracked_id: pending.tracked.as_deref(),
        };
        let owner = Owner {
            source,
            checkout: pending.checkout.as_ref(),
        };
        let root = owner.checkout.map_or(source.root, |t| t.path.as_str());
        self.start_action(
            root,
            &pending.action,
            Caller::Viewer(owner, None, terminal_id, pending.verification.as_ref()),
            pending.ticket,
            pending.grant,
        )
        .await
    }

    async fn start_action(
        self: &Arc<Self>,
        root: &str,
        id: &str,
        caller: Caller<'_>,
        ticket: Ticket,
        grant: String,
    ) -> Result<terminal::Run> {
        match self
            .prepare_action(root, id, caller, Some((ticket, grant)))
            .await?
        {
            Launch::Started(run) => Ok(run),
            Launch::Waiting(..) => unreachable!(),
        }
    }

    async fn prepare_action(
        self: &Arc<Self>,
        root: &str,
        id: &str,
        caller: Caller<'_>,
        admitted: Option<(Ticket, String)>,
    ) -> Result<Launch> {
        // Probe only reviewed actions. Load the catalog and recheck trust after
        // the potentially slow file scan, including on admission from the queue.
        let verification = match caller {
            Caller::Viewer(owner, _, _, Some(target)) => {
                if owner.checkout.is_some() || owner.source.tracked_id.is_some() {
                    return Err(CHANGED.into());
                }
                {
                    let data = self.data.lock().await;
                    owner.check(&data, root)?;
                    if !data
                        .action_reviews
                        .get(root)
                        .is_some_and(|review| review.trusted.contains_key(id))
                    {
                        return Err("Review and trust this action before running it.".into());
                    }
                }
                let directory = fs::canonicalize(root).await?;
                Some(
                    verification::prepare(
                        directory.to_str().ok_or(CHANGED)?,
                        owner.source.id,
                        id,
                        target,
                    )
                    .await?,
                )
            }
            _ => None,
        };
        let files = self.action_files(root).await?;
        let viewer = match caller {
            Caller::Viewer(owner, revision, terminal, _) => Some((owner, revision, terminal)),
            Caller::Workflow(job) => {
                job.check_origin().await?;
                None
            }
        };
        let owner = viewer.map(|(owner, _, _)| owner);
        if let Some(owner) = owner
            && let Some(target) = owner.checkout
        {
            self.cleanup_root(owner.source, target).await?;
        }
        // An alias can be redirected while waiting for the checkout lock.
        if fs::canonicalize(root).await? != files.directory
            || verification
                .as_ref()
                .is_some_and(|c| std::path::Path::new(&c.root) != files.directory)
        {
            return Err(CHANGED.into());
        }
        let mut d = self.action_state(root, &files, Some(id)).await?;
        if let Some(check) = &verification {
            check.validate(&d)?;
        }
        if let Some(owner) = owner {
            owner.check(&d, root)?;
        }
        if let Caller::Workflow(job) = caller
            && (!job.current(&d, root, id) || *self.app.shutdown.borrow())
        {
            return Err("Workflow is no longer active.".into());
        }
        let actions = d.catalog(root, &files)?;
        if *self.app.shutdown.borrow()
            || viewer
                .and_then(|(_, revision, _)| revision)
                .is_some_and(|revision| actions.revision != revision)
        {
            return Err(CHANGED.into());
        }
        if let Some(conflict) = actions.conflict {
            return Err(Blocked(conflict).into());
        }
        let Some(action) = actions
            .shared
            .iter()
            .chain(&actions.local)
            .find(|a| a.id == id)
        else {
            return Err(match (actions.problem, caller) {
                (Some(problem), _) => Blocked(problem).into(),
                (None, Caller::Viewer(..)) => CHANGED.into(),
                (None, Caller::Workflow(_)) => Blocked(format!(
                    "The project action ‘{id}’ no longer exists in this checkout."
                ))
                .into(),
            });
        };
        let standing = match caller {
            Caller::Workflow(_) => d.unattended(root).remove(id),
            Caller::Viewer(..) => None,
        };
        let approved = actions.unattended.iter().any(|allowed| allowed == id);
        let changed = standing.is_some() && !approved;
        // Every approval that covers this action now, the standing one first.
        let grants: Vec<_> = standing
            .filter(|_| approved)
            .map(|grant| grant.token)
            .into_iter()
            .chain(
                d.action_reviews
                    .get(root)
                    .and_then(|review| review.trusted.get(id).cloned()),
            )
            .collect();
        let Some(grant) = grants.first().cloned() else {
            return Err(match caller {
                Caller::Viewer(..) => "Review and trust this action before running it.".into(),
                Caller::Workflow(_) if changed => Blocked(format!(
                    "‘{}’ changed since you approved it, or this project is on another branch. Review it in Project actions and choose Allow unattended runs again.",
                    action.label
                ))
                .into(),
                Caller::Workflow(_) => Blocked(format!(
                    "‘{}’ needs your approval. Review it in Project actions, then trust it for now or choose Allow unattended runs.",
                    action.label
                ))
                .into(),
            });
        };
        // Allowing more while a run waits must not cancel the approval it started with.
        if admitted
            .as_ref()
            .is_some_and(|(_, token)| !grants.contains(token))
        {
            return Err(match caller {
                Caller::Viewer(..) => CHANGED.into(),
                Caller::Workflow(_) => Blocked(format!(
                    "The approval for ‘{}’ changed before it could start. Review it in Project actions, then run the workflow again.",
                    action.label
                ))
                .into(),
            });
        }
        if owner.is_some_and(|o| o.checkout.is_some()) && action.hook != Some(WorktreeHook::Cleanup)
        {
            return Err("Choose a cleanup hook for this checkout.".into());
        }
        let directory: Arc<std::path::Path> = files.directory.into();
        d.active_actions.retain(|(_, path)| path.strong_count() > 0);
        if owner.is_some_and(|o| o.checkout.is_some()) && d.action_in_use(&directory) {
            return Err("Worktree in use. Wait for the running action to finish.".into());
        }
        if admitted.is_none() {
            let resource = action.resource.unwrap_or_else(|| {
                let mut words = action.command.split_whitespace();
                jobs::classify(words.next().unwrap_or_default(), words)
            });
            if resource != tuki_protocol::JobResource::Light {
                let thread = owner.map(|o| o.source.id.to_owned());
                let ticket = self.app.jobs.enqueue(
                    resource,
                    action.label.clone(),
                    thread,
                    match caller {
                        Caller::Viewer(..) => None,
                        Caller::Workflow(job) => Some(job.flow.clone()),
                    },
                    viewer.map(|(_, _, terminal)| terminal),
                )?;
                return Ok(Launch::Waiting(ticket, grant));
            }
        }
        if let Some(check) = &verification {
            check.begin(&mut d, &self.store).await?;
        }
        d.active_actions
            .push((root.to_owned(), Arc::downgrade(&directory)));
        drop(d);
        let mut run = terminal::action(
            directory,
            &action.command,
            viewer.and(action.preview.as_deref()),
            admitted.map(|(ticket, _)| ticket),
        )?;
        if let Some(check) = verification {
            check.observe(self, &mut run);
        }
        Ok(Launch::Started(run))
    }

    pub(in crate::runtime) async fn project_actions(
        self: &Arc<Self>,
        viewer: &mut Viewer,
        owner: Owner<'_>,
        op: ProjectActionCommand,
    ) -> Result<Option<ProjectActions>> {
        use ProjectActionCommand::*;
        let root = owner
            .checkout
            .map_or(owner.source.root, |target| target.path.as_str());
        owner.check(&*self.data.lock().await, root)?;
        if owner.checkout.is_some() && matches!(op, Save { .. } | Delete { .. } | Unattended { .. })
        {
            return Err("Edit actions from the checkout itself.".into());
        }
        if let Run {
            revision,
            id,
            terminal_id,
            verification,
        } = op
        {
            viewer.check_terminal(&terminal_id)?;
            let launch = self
                .prepare_action(
                    root,
                    &id,
                    Caller::Viewer(owner, Some(&revision), &terminal_id, verification.as_ref()),
                    None,
                )
                .await?;
            match launch {
                Launch::Started(mut run) => {
                    run.terminal.thread = Some(viewer.selected.clone());
                    viewer.attach_terminal(terminal_id, run);
                }
                Launch::Waiting(ticket, grant) => {
                    viewer.pending_actions.insert(
                        terminal_id,
                        terminal::PendingAction {
                            verification,
                            announced: false,
                            ticket,
                            grant,
                            action: id,
                            size: None,
                            thread: owner.source.id.to_owned(),
                            project: owner.source.root.to_owned(),
                            tracked: owner.source.tracked_id.map(str::to_owned),
                            checkout: owner.checkout.cloned(),
                        },
                    );
                }
            }
            return Ok(None);
        }
        let files = self.action_files(root).await?;
        let checkout = match owner.checkout {
            Some(target) => Some(self.cleanup_root(owner.source, target).await?),
            None => None,
        };
        let grant = match &op {
            Trust {
                id, trusted: true, ..
            }
            | Unattended {
                id, allowed: true, ..
            } => Some(id.as_str()),
            _ => None,
        };
        let mut d = self.action_state(root, &files, grant).await?;
        owner.check(&d, root)?;
        let mut catalog = d.catalog(root, &files)?;
        match &op {
            Inspect => {
                if let Some(resolved) = &checkout {
                    d.check_checkout_setup(root, resolved)?;
                }
                return Ok(Some(catalog));
            }
            Save { revision, .. }
            | Delete { revision, .. }
            | Trust { revision, .. }
            | Unattended { revision, .. }
                if *revision != catalog.revision =>
            {
                return Err(CHANGED.into());
            }
            _ => {}
        }
        match op {
            Inspect | Run { .. } => unreachable!(),
            Trust { id, trusted, .. } => {
                if let Some(conflict) = catalog.conflict {
                    return Err(conflict.into());
                }
                let Some(action) = catalog
                    .shared
                    .iter()
                    .chain(&catalog.local)
                    .find(|a| a.id == id)
                else {
                    return Err(catalog.problem.map_or(CHANGED.into(), Into::into));
                };
                if owner.checkout.is_some() && action.hook != Some(WorktreeHook::Cleanup) {
                    return Err(CHANGED.into());
                }
                if !trusted {
                    // Withdrawing trust must not leave the wider permission behind.
                    d.set_unattended(&self.store, root, &id, None).await?;
                }
                let review = d.action_reviews.get_mut(root).ok_or(CHANGED)?;
                if trusted {
                    review.trusted.entry(id).or_insert_with(uuid);
                } else {
                    review.trusted.remove(&id);
                }
                review.revision = uuid();
            }
            Unattended {
                id, allowed, setup, ..
            } => {
                let grant = if allowed {
                    if let Some(conflict) = catalog.conflict {
                        return Err(conflict.into());
                    }
                    let shared = catalog.shared.iter().find(|a| a.id == id);
                    let action = shared
                        .or_else(|| catalog.local.iter().find(|a| a.id == id))
                        .ok_or(CHANGED)?;
                    if !catalog.trusted.contains(&id) {
                        return Err("Review and trust this action first.".into());
                    }
                    Some(Grant {
                        setup: setup == Some(true) && action.hook == Some(WorktreeHook::Setup),
                        token: uuid(),
                        scope: grant_scope(&files.scope, shared.is_some(), action)?,
                    })
                } else {
                    None
                };
                d.set_unattended(&self.store, root, &id, grant).await?;
                let review = d.action_reviews.get_mut(root).ok_or(CHANGED)?;
                review.revision = uuid();
            }
            Save { .. } | Delete { .. } => {
                let mut removed = None;
                match op {
                    Save { action, .. } => {
                        if let Some(previous) = catalog.local.iter_mut().find(|a| a.id == action.id)
                        {
                            *previous = action;
                        } else {
                            catalog.local.push(action);
                        }
                        validate(&catalog.local)?;
                        if let Some(conflict) = conflict(&catalog.shared, &catalog.local) {
                            return Err(conflict.into());
                        }
                    }
                    Delete { id, .. } => {
                        let index = catalog
                            .local
                            .iter()
                            .position(|a| a.id == id)
                            .ok_or(CHANGED)?;
                        catalog.local.remove(index);
                        removed = Some(id);
                    }
                    _ => unreachable!(),
                }
                let mut prefs = d.preferences.clone();
                if let Some(id) = removed
                    && let Some(grants) = prefs[UNATTENDED][root].as_object_mut()
                {
                    grants.remove(&id);
                }
                prefs["projectActions"][root] = json!(catalog.local);
                d.save_preferences(&self.store, prefs).await?;
                d.action_reviews.remove(root);
            }
        }
        Ok(Some(d.catalog(root, &files)?))
    }
}

// The source grant covers one reviewed setup action only. Recheck its token
// after resource admission and compare the actual checkout's definition.
pub(super) struct Setup {
    action: ProjectAction,
    token: String,
    shared: bool,
}
impl Hub {
    pub(super) async fn worktree_setup(&self, source: &str) -> Result<Vec<Setup>> {
        let before = read_definitions(source, true).await?;
        self.data.lock().await.setup_grants(source, &before)
    }
    pub(super) async fn admit_setup(&self, thread: &str, setup: &Setup) -> Result<Option<Ticket>> {
        let action = &setup.action;
        let resource = action.resource.unwrap_or_else(|| {
            let mut words = action.command.split_whitespace();
            jobs::classify(words.next().unwrap_or_default(), words)
        });
        if resource == tuki_protocol::JobResource::Light {
            return Ok(None);
        }
        let mut ticket = self.app.jobs.enqueue(
            resource,
            action.label.clone(),
            Some(thread.to_owned()),
            None,
            None,
        )?;
        ticket.wait().await?;
        Ok(Some(ticket))
    }
    pub(super) async fn run_worktree_setup(
        &self,
        viewer: &worktrees::DraftOwner<'_>,
        source: &str,
        target: &str,
        hook: Setup,
        ticket: Option<Ticket>,
    ) -> Result<()> {
        let Setup {
            action,
            token,
            shared,
        } = hook;
        let current = read_definitions(source, true).await?;
        let destination = read_definitions(target, true).await?;
        let same = destination.shared.iter().find(|a| a.id == action.id);
        if destination.problem.is_some()
            || if shared {
                !same.is_some_and(|a| json!(a) == json!(action))
            } else {
                same.is_some()
            }
        {
            return Err(CHANGED.into());
        }
        let mut process = {
            let mut data = self.data.lock().await;
            viewer.check_setup(&data, source)?;
            if !data
                .setup_grants(source, &current)?
                .iter()
                .any(|s| s.token == token)
            {
                return Err(CHANGED.into());
            }
            let directory: Arc<std::path::Path> = destination.directory.into();
            data.active_actions
                .retain(|(_, path)| path.strong_count() > 0);
            data.active_actions
                .push((target.to_owned(), Arc::downgrade(&directory)));
            terminal::action(directory, &action.command, None, ticket)?
        };
        let mut reading = true;
        let mut shutdown = self.app.shutdown.clone();
        let deadline = tokio::time::sleep(std::time::Duration::from_secs(900));
        tokio::pin!(deadline);
        loop {
            tokio::select! {
                _ = shutdown.wait_for(|stop| *stop) => return Err("Server shutting down.".into()),
                _ = &mut deadline => return Err("Worktree setup timed out.".into()),
                chunk = process.output.recv(), if reading => reading = chunk.is_some(),
                result = &mut process.exit => {
                    if !matches!(result, Ok(0)) {
                        return Err("Worktree setup failed. Check the setup action before trying again.".into());
                    }
                    break;
                }
            }
        }
        Ok(())
    }
}
impl Data {
    fn setup_grants(&self, root: &str, files: &Definitions) -> Result<Vec<Setup>> {
        self.check_project(root)?;
        let grants = self.unattended(root);
        if !grants.values().any(|grant| grant.setup) {
            return Ok(vec![]);
        }
        let local = self.local_actions(root)?;
        if files.problem.is_some() || conflict(&files.shared, &local).is_some() {
            return Err(CHANGED.into());
        }
        let mut setup = Vec::new();
        for (shared, actions) in [(true, &files.shared), (false, &local)] {
            for action in actions {
                if let Some(grant) = grants.get(&action.id).filter(|grant| grant.setup) {
                    if action.hook != Some(WorktreeHook::Setup)
                        || grant.scope != grant_scope(&files.scope, shared, action)?
                    {
                        return Err(CHANGED.into());
                    }
                    setup.push(Setup {
                        action: action.clone(),
                        token: grant.token.clone(),
                        shared,
                    });
                }
            }
        }
        if setup.len() != grants.values().filter(|grant| grant.setup).count() {
            return Err(CHANGED.into());
        }
        Ok(setup)
    }
}

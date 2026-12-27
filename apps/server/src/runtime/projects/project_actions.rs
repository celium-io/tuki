//! The profile stores definitions only. Reviews are scoped to this server and checkout.
use crate::runtime::{
    Arc, Data, Hub, PathBuf, Result, Value, Viewer,
    jobs::{self, Ticket},
    json, terminal, uuid, workflows, workspace, worktrees,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use tokio::{fs, io::AsyncReadExt};
use tuki_protocol::{
    ProjectAction, ProjectActionCommand, ProjectActions, WorktreeHook, WorktreeTarget,
};

mod verification;

const CHANGED: &str = "Project actions or checkout changed. Refresh and review again.";
const LIMIT: u64 = 64 * 1024;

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

fn validate(actions: &[ProjectAction]) -> Result<()> {
    if actions.len() > 32 {
        return Err("Keep at most 32 actions per project.".into());
    }
    let mut ids = HashSet::new();
    let readable = |text: &str| {
        !text.trim().is_empty() && !text.chars().any(|c|
        c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'))
    };
    for action in actions {
        if !valid_id(&action.id) || !ids.insert(&action.id) {
            return Err(
                "Use a unique action ID of up to 64 letters, digits, dashes or underscores.".into(),
            );
        }
        if !readable(&action.label)
            || action.label.len() > 80
            || !readable(&action.command)
            || action.command.len() > 4096
        {
            return Err(
                "Use a single visible line for the label and command (80 and 4096 bytes maximum)."
                    .into(),
            );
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
                return Err("Use a loopback HTTP(S) preview with an explicit port and no credentials, query or fragment.".into());
            }
        }
    }
    Ok(())
}

// A branch can introduce a shared ID that already exists locally. Keep the
// catalog readable so the user can remove local actions one at a time.
fn conflict(shared: &[ProjectAction], local: &[ProjectAction]) -> Option<String> {
    if let Some(action) = local.iter().find(|a| shared.iter().any(|b| a.id == b.id)) {
        return Some(format!(
            "The action ID ‘{}’ must be unique. Delete the local action or change its ID in tuki.json.",
            action.id
        ));
    }
    (shared.len() + local.len() > 32)
        .then(|| "Delete local actions or edit tuki.json to keep at most 32 actions.".into())
}

struct Definitions {
    directory: PathBuf,
    shared: Vec<ProjectAction>,
    digest: [u8; 32],
    // Keep Tuki checkout changes serialized through validation and process creation.
    _guard: Option<tokio::sync::OwnedMutexGuard<()>>,
}

async fn load(root: &str) -> Result<Definitions> {
    let path = fs::canonicalize(root)
        .await
        .map_err(|_| "Project folder is missing.")?;
    let meta = fs::metadata(&path).await?;
    if !meta.is_dir() {
        return Err("Project folder is missing.".into());
    }
    let mut hash = Sha256::new();
    hash.update(path.as_os_str().as_encoded_bytes());
    hash.update(format!("{:?}", meta.created().ok()));
    let mut guard = None;
    for dir in path.ancestors() {
        if fs::try_exists(dir.join(".git")).await? {
            guard = Some(workspace::git_lock(&path).await?);
            break;
        }
    }
    if guard.is_some() {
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
        if let Ok(commit) = commit {
            hash.update(commit);
        } else if git(&path, &["symbolic-ref", "HEAD"]).await.is_err() {
            return Err("Cannot verify this checkout.".into());
        }
    }
    let file = path.join("tuki.json");
    let meta = match fs::symlink_metadata(&file).await {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Definitions {
                directory: path,
                shared: vec![],
                digest: hash.finalize().into(),
                _guard: guard,
            });
        }
        Err(err) => return Err(err.into()),
    };
    if !meta.is_file() || meta.len() > LIMIT || fs::canonicalize(&file).await? != file {
        return Err("Use a regular tuki.json file of at most 64 KiB in the project root.".into());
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
    hash.update(format!("{:?}", meta.modified()?));
    hash.update(&bytes);
    let config: File = serde_json::from_slice(&bytes)
        .map_err(|_| "Invalid tuki.json. Check the project actions guide.")?;
    Ok(Definitions {
        directory: path,
        shared: config.actions,
        digest: hash.finalize().into(),
        _guard: guard,
    })
}

impl Data {
    pub(in crate::runtime) fn local_actions(&self, root: &str) -> Result<Vec<ProjectAction>> {
        let value = &self.preferences["projectActions"][root];
        if value.is_null() {
            return Ok(vec![]);
        }
        serde_json::from_value(value.clone()).map_err(|_| "Invalid local project actions.".into())
    }

    fn catalog(
        &mut self,
        root: &str,
        shared: Vec<ProjectAction>,
        digest: [u8; 32],
    ) -> Result<ProjectActions> {
        self.check(root)?;
        let local = self.local_actions(root)?;
        if let Err(err) = validate(&shared).and_then(|()| validate(&local)) {
            self.action_reviews.remove(root);
            return Err(err);
        }
        let digest: [u8; 32] = Sha256::new()
            .chain_update(digest)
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
            conflict: conflict(&shared, &local),
            shared,
            local,
            trusted: review.trusted.keys().cloned().collect(),
        })
    }
}

#[derive(Clone, Copy)]
pub(in crate::runtime) struct Owner<'a> {
    pub source: worktrees::Source<'a>,
    pub checkout: Option<&'a WorktreeTarget>,
}

enum Launch {
    Started(terminal::Run, Option<String>),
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
        if result.is_err() {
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
        data.check_checkout_setup(root, &resolved)?;
        Ok(data)
    }

    /// Both callers need an existing review. A workflow must still own the
    /// running checkpoint after every filesystem and checkout check.
    pub(in crate::runtime) async fn run_project_action(
        self: &Arc<Self>,
        root: &str,
        id: &str,
        job: &workflows::ActionRun,
    ) -> Result<(terminal::Run, Option<String>)> {
        let caller = Caller::Workflow(job);
        let launch = self.prepare_action(root, id, caller, None).await?;
        match launch {
            Launch::Started(run, preview) => Ok((run, preview)),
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
    ) -> Result<(terminal::Run, Option<String>)> {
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
    ) -> Result<(terminal::Run, Option<String>)> {
        match self
            .prepare_action(root, id, caller, Some((ticket, grant)))
            .await?
        {
            Launch::Started(run, preview) => Ok((run, preview)),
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
        let actions = d.catalog(root, files.shared, files.digest)?;
        if *self.app.shutdown.borrow()
            || viewer
                .and_then(|(_, revision, _)| revision)
                .is_some_and(|revision| actions.revision != revision)
        {
            return Err(CHANGED.into());
        }
        if let Some(conflict) = actions.conflict {
            return Err(conflict.into());
        }
        let action = actions
            .shared
            .iter()
            .chain(&actions.local)
            .find(|a| a.id == id)
            .ok_or(CHANGED)?;
        let grant = d
            .action_reviews
            .get(root)
            .and_then(|review| review.trusted.get(id))
            .cloned()
            .ok_or("Review and trust this action before running it.")?;
        if admitted.as_ref().is_some_and(|(_, token)| *token != grant) {
            return Err(CHANGED.into());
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
            admitted.map(|(ticket, _)| ticket),
        )?;
        if let Some(check) = verification {
            check.observe(self, &mut run);
        }
        Ok(Launch::Started(run, action.preview.clone()))
    }

    pub(in crate::runtime) async fn project_actions(
        self: &Arc<Self>,
        viewer: &mut Viewer,
        owner: Owner<'_>,
        op: ProjectActionCommand,
    ) -> Result<Value> {
        use ProjectActionCommand::*;
        let root = owner
            .checkout
            .map_or(owner.source.root, |target| target.path.as_str());
        owner.check(&*self.data.lock().await, root)?;
        if owner.checkout.is_some() && matches!(op, Save { .. } | Delete { .. }) {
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
                Launch::Started(mut run, preview) => {
                    run.terminal.thread = Some(viewer.selected.clone());
                    viewer.attach_terminal(terminal_id, run, preview);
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
            return Ok(Value::Null);
        }
        let files = self.action_files(root).await?;
        let checkout = match owner.checkout {
            Some(target) => Some(self.cleanup_root(owner.source, target).await?),
            None => None,
        };
        let grant = match &op {
            Trust {
                id, trusted: true, ..
            } => Some(id.as_str()),
            _ => None,
        };
        let mut d = self.action_state(root, &files, grant).await?;
        owner.check(&d, root)?;
        let mut catalog = d.catalog(root, files.shared, files.digest)?;
        match &op {
            Inspect => {
                if let Some(resolved) = &checkout {
                    d.check_checkout_setup(root, resolved)?;
                }
                return Ok(json!(catalog));
            }
            Save { revision, .. } | Delete { revision, .. } | Trust { revision, .. }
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
                let action = catalog
                    .shared
                    .iter()
                    .chain(&catalog.local)
                    .find(|a| a.id == id)
                    .ok_or(CHANGED)?;
                if owner.checkout.is_some() && action.hook != Some(WorktreeHook::Cleanup) {
                    return Err(CHANGED.into());
                }
                let review = d.action_reviews.get_mut(root).ok_or(CHANGED)?;
                if trusted {
                    review.trusted.entry(id).or_insert_with(uuid);
                } else {
                    review.trusted.remove(&id);
                }
                review.revision = uuid();
            }
            Save { .. } | Delete { .. } => {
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
                    }
                    _ => unreachable!(),
                }
                let mut prefs = d.preferences.clone();
                prefs["projectActions"][root] = json!(catalog.local);
                d.save_preferences(&self.store, prefs).await?;
                d.action_reviews.remove(root);
            }
        }
        Ok(json!(d.catalog(root, catalog.shared, files.digest)?))
    }
}

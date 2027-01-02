use super::{
    Arc, CHANGED, Data, Hub, NewWorktree, Path, PathBuf, Result, Source, WorktreeMode, can_move,
    git, include, json, uuid,
};
use crate::runtime::{Viewer, ViewerRole};
use sha2::{Digest, Sha256};
use tuki_protocol::DraftCheckout;

pub(super) fn worktrees_dir(path: &Path) -> Result<PathBuf> {
    let root = dunce::canonicalize(path)?;
    if !path.is_absolute()
        || root != path
        || root.ancestors().any(|parent| {
            !include::directory(parent) || parent.join(".git").symlink_metadata().is_ok()
        })
    {
        return Err("Choose an existing unlinked folder outside Git repositories.".into());
    }
    Ok(root)
}

fn branch_name(text: &str, prefix: &str) -> String {
    let mut text = text.to_owned();
    crate::runtime::agent_tools::secrets::redact_text(&mut text, 0, &mut 0);
    let words: Vec<_> = text
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty() && s.len() < 24)
        .take(6)
        .collect();
    let slug = words.join("-").to_ascii_lowercase();
    let slug = if slug.is_empty() { "thread" } else { &slug };
    format!("{prefix}{slug}-{}", &uuid()[..8])
}

pub(in crate::runtime) struct DraftOwner<'a> {
    pub id: &'a str,
    pub role: &'a ViewerRole,
    connection: &'a Arc<()>,
    draft: Option<Intent>,
    patterns: Option<String>,
}

#[derive(Clone, PartialEq, serde::Serialize)]
struct Intent {
    project: String,
    text: String,
    folder: Option<String>,
    prefix: String,
    submodules: bool,
    revision: u32,
    generation: u32,
    provider: String,
    worktree: bool,
    position: Option<i64>,
    settings: serde_json::Value,
}
impl<'a> From<&'a Viewer> for DraftOwner<'a> {
    fn from(viewer: &'a Viewer) -> Self {
        Self {
            id: &viewer.selected,
            role: &viewer.role,
            connection: &viewer.connection,
            draft: None,
            patterns: None,
        }
    }
}
impl DraftOwner<'_> {
    fn intent(&self, d: &Data, root: &str) -> Result<Intent> {
        self.check_connected()?;
        let t = d.source(Source {
            selected: self.id,
            id: self.id,
            root,
            tracked_id: None,
        })?;
        t.require_owner(self.connection)?;
        if !t.meta.fields["newWorktree"].is_boolean()
            || !can_move(t)
            || t.meta.fields["parentId"].is_string()
            || t.meta.fields["worktreeProposal"].is_object()
            || self.role.phone().is_some()
                && (t.meta.fields["newWorktree"] != true
                    || d.draft_preference(root, "checkout") != "worktree")
        {
            return Err("Review the current draft and its checkout before sending.".into());
        }
        Ok(Intent {
            project: d.worktree_project(root)?.to_owned(),
            text: t.meta.draft.clone(),
            folder: d
                .draft_preference(root, "worktreeFolder")
                .as_str()
                .map(str::to_owned),
            prefix: d
                .draft_preference(root, "branchPrefix")
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            submodules: d.draft_preference(root, "submodules") == true,
            provider: t.meta.provider.clone(),
            revision: t.meta.draft_revision,
            generation: t.meta.draft_generation,
            worktree: t.meta.fields["newWorktree"] == true,
            position: t.handoff_position(),
            settings: json!([
                t.meta.fields["initialModel"],
                t.meta.fields["initialEffort"],
                t.meta.fields["initialMode"]
            ]),
        })
    }
    pub(in crate::runtime::projects) fn check_setup(&self, data: &Data, root: &str) -> Result<()> {
        self.check_connected()?;
        if let Some(review) = &self.draft
            && self.intent(data, root)? != *review
        {
            return Err(CHANGED.into());
        }
        Ok(())
    }
    pub(super) fn check_connected(&self) -> Result<()> {
        if let Some(grant) = self.role.phone() {
            grant.check()?;
        }
        Ok(())
    }
}

impl NewWorktree<'_> {
    pub(in crate::runtime) async fn setup_draft(
        &mut self,
        hub: &Hub,
        viewer: &DraftOwner<'_>,
        submodules: bool,
        files: &[String],
    ) -> Result<()> {
        let source = self.root.to_str().ok_or(CHANGED)?;
        let setup = hub.worktree_setup(source).await?;
        let target = Path::new(&self.path);
        viewer.check_connected()?;
        if submodules {
            git(
                target,
                &["submodule", "update", "--init", "--recursive", "--checkout"],
            )
            .await
            .map_err(|_| "Could not initialize submodules. Check their URLs and access.")?;
        }
        if !files.is_empty() {
            let (patterns, matches) = include::plan(self.root).await?;
            if matches != files
                || viewer
                    .patterns
                    .as_ref()
                    .is_some_and(|expected| *expected != patterns)
            {
                return Err(CHANGED.into());
            }
            if !super::workspace::ignored_files(target, files)
                .await
                .unwrap_or(false)
            {
                return Err("The new checkout must also ignore every included file.".into());
            }
            let from = self.root.to_owned();
            let to = target.to_owned();
            let names = files.to_vec();
            viewer.check_setup(&*hub.data.lock().await, source)?;
            tokio::task::spawn_blocking(move || include::copy(&from, &to, &names)).await??;
        }
        for hook in setup {
            // Admission can wait for a long build. Leave the source checkout
            // free for other viewers to change or revoke their grant.
            drop(self.guard.take());
            let ticket = tokio::time::timeout(
                std::time::Duration::from_secs(300),
                hub.admit_setup(viewer.id, &hook),
            )
            .await;
            self.guard = Some(super::git_lock(self.root).await?);
            let ticket = ticket.map_err(|_| "Timed out waiting for worktree setup.")??;
            self.verify_target().await?;
            hub.run_worktree_setup(viewer, source, &self.path, hook, ticket)
                .await?;
        }
        self.verify_target().await
    }
    pub(in crate::runtime) async fn verify_target(&self) -> Result<()> {
        let target = Path::new(&self.path);
        if !include::directory(target) || dunce::canonicalize(target)? != target {
            return Err(CHANGED.into());
        }
        if git(target, &["rev-parse", "HEAD"]).await?.trim() != self.commit
            || git(target, &["symbolic-ref", "--short", "HEAD"])
                .await?
                .trim()
                != self.branch
        {
            return Err(CHANGED.into());
        }
        Ok(())
    }
}

impl Hub {
    pub(in crate::runtime) async fn prepare_draft_worktree(
        self: &Arc<Self>,
        mut viewer: DraftOwner<'_>,
        root: &str,
        draft_revision: u32,
        branch: Option<String>,
        review: Option<String>,
    ) -> Result<DraftCheckout> {
        let id = viewer.id;
        let phone = viewer.role.phone().is_some();
        if phone && (branch.is_some() || review.is_some()) {
            return Err(CHANGED.into());
        }
        let intent = viewer.intent(&*self.data.lock().await, root)?;
        if intent.revision != draft_revision {
            return Err(CHANGED.into());
        }
        let Intent {
            project,
            text,
            folder,
            prefix,
            submodules,
            ..
        } = &intent;
        let suggested = branch.clone().unwrap_or_else(|| branch_name(text, prefix));
        let mut checkout = NewWorktree::prepare_at(
            root,
            project.clone(),
            &suggested,
            None,
            None,
            folder.clone(),
        )
        .await?;
        let (patterns, files) = include::plan(checkout.root).await?;
        let digest = |v: serde_json::Value| {
            Sha256::digest(v.to_string())
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        };
        let grant = digest(json!([project, root, folder, patterns, files]));
        let revision = digest(json!([
            grant,
            id,
            draft_revision,
            checkout.commit,
            checkout.branch,
            intent
        ]));
        let approved = {
            let data = self.data.lock().await;
            if viewer.intent(&data, root)? != intent {
                return Err(CHANGED.into());
            }
            data.preferences["worktreeIncludes"][root] == grant
        };
        if let Some(confirmed) = &review {
            if *confirmed != revision {
                return Err(CHANGED.into());
            }
        } else if !files.is_empty() && !approved {
            if phone {
                return Err("Review the worktree files on your computer before sending.".into());
            }
            return Ok(DraftCheckout::Review {
                revision,
                branch: checkout.branch,
                commit: checkout.commit,
                files,
            });
        }
        // Admission can release the Git lock. A second request must not
        // start a second setup command for this draft during that wait.
        let reservation = Arc::new(());
        {
            let mut data = self.data.lock().await;
            if viewer.intent(&data, root)? != intent {
                return Err(CHANGED.into());
            }
            let t = data.thread(id)?;
            if t.preparing_checkout.upgrade().is_some() {
                return Err("This draft is already preparing a worktree.".into());
            }
            t.preparing_checkout = Arc::downgrade(&reservation);
        }
        viewer.draft = Some(intent.clone());
        viewer.patterns = Some(patterns);
        checkout.add().await?;
        let result = async {
            if viewer.intent(&*self.data.lock().await, root)? != intent {
                return Err(CHANGED.into());
            }
            checkout
                .setup_draft(self, &viewer, *submodules, &files)
                .await?;
            let mut d = self.data.lock().await;
            if viewer.intent(&d, root)? != intent {
                return Err(CHANGED.into());
            }
            let permission = (!files.is_empty() && !approved).then_some(grant.as_str());
            self.bind_worktree(
                &mut d,
                id,
                checkout.path.clone(),
                WorktreeMode::MoveDraft,
                Some((root, permission)),
                Some(&checkout.branch),
            )
            .await?;
            Ok(DraftCheckout::Ready {
                branch: checkout.branch.clone(),
            })
        }
        .await;
        let ready = checkout.finish(result).await?;
        let mut data = self.data.lock().await;
        let thread = data.thread(id)?;
        if thread.meta.workspace == checkout.path {
            thread.prepare_new(self)?;
        }
        Ok(ready)
    }
}

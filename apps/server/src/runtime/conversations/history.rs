//! Changes that affect more than one conversation.
use crate::runtime::{
    ArchiveThreads, Data, Hub, Remove, Result, Store, Thread, Viewer, json, now, string, uuid,
    worktrees::{NewWorktree, Source},
};
use std::collections::{HashMap, HashSet};
use tuki_protocol::{ForkWorktree, MessageCheckpoint};

impl Data {
    fn fork_project(
        &self,
        viewer: &Viewer,
        point: &MessageCheckpoint,
        handoff: Option<i64>,
        root: &str,
    ) -> Result<&str> {
        self.check(root)?;
        let parent = self.source(Source {
            selected: &viewer.selected,
            id: &viewer.selected,
            root,
            tracked_id: None,
        })?;
        parent.review_fork(viewer, point, handoff)?;
        parent.checkpoint_entry(point)?;
        if parent.has_unsaved_entries() {
            return Err("The conversation changed. Review the message again.".into());
        }
        self.worktree_project(root)
    }
}

impl Hub {
    pub(in crate::runtime) async fn fork_in_worktree(
        &self,
        viewer: &mut Viewer,
        point: &MessageCheckpoint,
        handoff: Option<i64>,
        request: ForkWorktree,
    ) -> Result<String> {
        let project = {
            let mut d = self.data.lock().await;
            let project = d
                .fork_project(viewer, point, handoff, &request.root)?
                .to_owned();
            d.thread(&viewer.selected)?.checkpoint_prompt(point)?;
            project
        };
        let tree = NewWorktree::prepare(
            &request.root,
            project,
            &request.branch,
            &request.base.name,
            Some(&request.base.commit),
        )
        .await?;
        if self
            .data
            .lock()
            .await
            .fork_project(viewer, point, handoff, &request.root)?
            != tree.project_id
        {
            return Err("The project changed. Review the worktree again.".into());
        }
        tree.add().await?;
        let result = self
            .fork_from_here(viewer, point, handoff, Some((&request.root, &tree)))
            .await;
        tree.finish(result).await
    }

    pub(in crate::runtime) async fn fork_from_here(
        &self,
        viewer: &mut Viewer,
        point: &MessageCheckpoint,
        handoff: Option<i64>,
        checkout: Option<(&str, &NewWorktree<'_>)>,
    ) -> Result<String> {
        let id = &viewer.selected;
        let review = |viewer: &Viewer, d: &mut Data| -> Result<()> {
            if let Some((root, tree)) = checkout {
                if d.fork_project(viewer, point, handoff, root)? != tree.project_id {
                    return Err("The project changed. Review the worktree again.".into());
                }
            } else {
                d.thread(id)?.review_fork(viewer, point, handoff)?;
            }
            Ok(())
        };
        let mut d = self.data.lock().await;
        review(viewer, &mut d)?;
        let draft = d.thread(id)?.checkpoint_prompt(point)?;
        let mut fork = d.new_fork(id, Some(&point.cursor_id))?;
        let mut copies = None;
        if let Some(mut prompt) = draft {
            if prompt.images.iter().any(|image| image.stored.is_some()) {
                // Copies can be large. Recheck the source after releasing the workspace lock.
                drop(d);
                copies = Some(
                    crate::runtime::attachments::share(id, &fork.meta.id, &mut prompt.images)
                        .await?,
                );
                d = self.data.lock().await;
                review(viewer, &mut d)?;
                d.thread(id)?
                    .check_fork_after_copy(point, &fork.meta.workspace)?;
            }
            fork.restore_prompt_draft(prompt);
        }
        let fork_id = d
            .save_fork_thread(&self.store, id, fork, checkout.map(|(_, tree)| tree))
            .await?;
        if let Some(copies) = copies {
            copies.commit();
        }
        Ok(fork_id)
    }
}

impl Thread {
    fn review_fork(
        &self,
        viewer: &Viewer,
        point: &MessageCheckpoint,
        handoff: Option<i64>,
    ) -> Result<()> {
        viewer.check_connected()?;
        self.require_owner(&viewer.connection)?;
        self.require_fork(Some(&point.cursor_id))?;
        if self.handoff_position() != handoff {
            return Err("The checkpoint changed. Review the message again.".into());
        }
        Ok(())
    }

    fn check_fork_after_copy(&self, point: &MessageCheckpoint, workspace: &str) -> Result<()> {
        if self.meta.workspace != workspace {
            return Err("The folder changed. Review the message again.".into());
        }
        // The transcript revision alone does not identify the cursor boundary.
        self.checkpoint_entry(point)?
            .ok_or("Choose a user message to fork.")?;
        Ok(())
    }

    fn require_fork(&self, cursor: Option<&str>) -> Result<()> {
        if self.meta.fields["canFork"] != true
            || self.busy()
            || cursor.is_some_and(|id| !self.checkpoint(id).is_some_and(|(c, _)| c["fork"] == true))
        {
            return Err("Cannot fork this session".into());
        }
        Ok(())
    }
}

// Largest millisecond timestamp that a JavaScript Date can display.
pub(in crate::runtime) const MAX_WAKE_TIME: u64 = 8_640_000_000_000_000;

#[derive(Clone, Copy)]
pub(in crate::runtime) enum Change {
    Archive(bool),
    Delete,
}

#[derive(Clone, Copy)]
enum Descendants {
    Finished,
    ArchivedWithParent,
    OrganizedWithParent,
}

impl super::Entry {
    fn fork_excerpt(&self) -> Option<String> {
        if self.is_delegation_notice() {
            if self.fields["wakeId"]
                .as_str()
                .is_some_and(|id| id.starts_with("pull:"))
            {
                return Some("Pull request follow-up".into());
            }
            let question = self.fields["wakeId"].as_str().map_or_else(
                || self.fields["delegationNotice"] == "question",
                |id| id.starts_with("question:"),
            );
            if question {
                return Some("A delegated task needs input".into());
            }
            return Some(
                match self.fields["wakeChildren"].as_array().map_or(0, Vec::len) {
                    0 => "Delegated work finished".into(),
                    1 => "1 delegated task finished".into(),
                    n => format!("{n} delegated tasks finished"),
                },
            );
        }
        let (_, text) = self.visible_message()?;
        let text = text.trim();
        if text.is_empty() {
            return None;
        }
        let mut chars = text.chars();
        let mut label: String = chars.by_ref().take(120).collect();
        if chars.next().is_some() {
            if let Some(end) = label.rfind(char::is_whitespace) {
                label.truncate(end);
            }
            label.push('…');
        }
        Some(label)
    }
}

impl Thread {
    // A later question with no answer must not fall back to an earlier turn.
    pub(in crate::runtime) fn last_answer(&self) -> Option<(&str, String)> {
        use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
        use sha2::{Digest, Sha256};

        if self.meta.fields["archived"] == true || self.busy_including_scheduled_work() {
            return None;
        }
        let entry = self
            .entries
            .iter()
            .rev()
            .find(|e| e.visible_message().is_some())?;
        let ("agent", text) = entry.visible_message()? else {
            return None;
        };
        if text.trim().is_empty() {
            return None;
        }
        let identity = (
            entry.position,
            entry.revision,
            &entry.fields["time"],
            &self.meta.fields["title"],
        );
        let mut digest = Sha256::new();
        digest.update(serde_json::to_vec(&identity).ok()?);
        digest.update(text.as_bytes());
        Some((text, URL_SAFE_NO_PAD.encode(digest.finalize())))
    }

    pub(in crate::runtime) fn reviewed_answer(
        &self,
        parent: &str,
        revision: &str,
    ) -> Result<String> {
        if self.meta.fields["parentId"] != parent {
            return Err("Open the original parent thread and try again.".into());
        }
        let Some((text, current)) = self.last_answer() else {
            return Err(
                "No finished answer available. Open the child thread and wait for a reply.".into(),
            );
        };
        if current != revision {
            return Err("The answer changed. Review the latest answer and try again.".into());
        }
        Ok(format!(
            "From {}\n{text}",
            string(&self.meta.fields["title"])?
        ))
    }

    pub(in crate::runtime) fn needs_attention(&self, phone: bool) -> bool {
        self.meta.fields["quotaPause"]["scheduled"] == false
            || !self.chat.permissions.is_empty()
            || (!phone
                && (self.github_approval.is_some()
                    || self.message_approval.is_some()
                    || self.secret.as_ref().is_some_and(|s| s.pending().is_some())))
            || self.chat.fields["workState"]["state"] == "requires_action"
    }

    pub(in crate::runtime) fn clear_organization(&mut self) {
        if let Some(fields) = self.meta.fields.as_object_mut() {
            fields.remove("wokeAt");
            fields.remove("organization");
            fields.remove("organizedWith");
            fields.remove("settledReason");
        }
    }

    pub(super) fn active_or_waiting(&self) -> bool {
        self.schedule_active()
            || self.needs_attention(false)
            || self.meta.fields["resumeId"].is_string()
    }

    pub(super) fn has_pending_work(&self) -> bool {
        !self.meta.draft.is_empty()
            || !self.meta.draft_files.is_empty()
            || !self.outbox.images.is_empty()
            || self.outbox.pending.is_some()
            || !self.outbox.queue.is_empty()
            || !self.meta.fields["quotaPause"].is_null()
            || self.meta.work.iter().any(|i| i.unfinished())
            || self.has_active_task()
            || self.has_pending_results()
    }

    fn finished_child(&self) -> bool {
        self.composer.is_none()
            && self.meta.fields["hasLocalTurn"] == true
            && !self.has_pending_work()
            && !self.active_or_waiting()
    }

    pub(in crate::runtime) async fn set_flag(
        &mut self,
        store: &Store,
        field: &str,
        enabled: bool,
    ) -> Result<()> {
        let previous = self.meta.fields.clone();
        self.meta.fields[field] = json!(enabled);
        if field == "unread" {
            self.meta.fields["manualUnread"] = json!(enabled);
        }
        if let Err(error) = self.save(store).await {
            self.meta.fields = previous;
            return Err(error);
        }
        self.organization_revision = uuid();
        Ok(())
    }
}

impl Data {
    // Only follow the parent that moved this row. A manual change clears that link.
    fn descendants(
        &self,
        id: &str,
        include: Descendants,
        local: bool,
        jobs: &HashSet<String>,
    ) -> Vec<String> {
        let Some(source) = self.threads.get(id) else {
            return vec![];
        };
        let mut children = HashMap::<&str, Vec<&Thread>>::new();
        let mut busy_sides = HashSet::new();
        // Owners still need their session to receive the delegation result.
        let mut delegating: HashSet<_> = self
            .remote_tasks
            .iter()
            .filter_map(std::sync::Weak::upgrade)
            .map(|task| task.owner.clone())
            .collect();
        let root = &source.meta.workspace;
        for t in self.threads.values() {
            if let Some(owner) = t.active_task_owner() {
                delegating.insert(owner.to_owned());
            }
            let Some(parent) = t.meta.fields["parentId"].as_str() else {
                continue;
            };
            if t.meta.fields["sideChat"] == true {
                if t.active_or_waiting()
                    || jobs.contains(&t.meta.id)
                    || (matches!(include, Descendants::Finished) && t.has_pending_work())
                {
                    busy_sides.insert(parent);
                }
            } else if t.meta.workspace == *root
                || (!local
                    && self.primary_folder(root).is_some()
                    && self.primary_folder(root) == self.primary_folder(&t.meta.workspace))
            {
                children.entry(parent).or_default().push(t);
            }
        }
        let mut pending = vec![id];
        let mut result = Vec::new();
        while let Some(parent) = pending.pop() {
            for child in children.remove(parent).unwrap_or_default() {
                let fields = &child.meta.fields;
                if child.meta.id == id || busy_sides.contains(child.meta.id.as_str()) {
                    continue;
                }
                let eligible = match include {
                    Descendants::ArchivedWithParent => {
                        fields["archived"] == true && fields["archivedWith"] == parent
                    }
                    Descendants::OrganizedWithParent => {
                        fields["archived"] != true && fields["organizedWith"] == parent
                    }
                    Descendants::Finished => {
                        fields["archived"] != true
                            && child.finished_child()
                            && !jobs.contains(&child.meta.id)
                            && !delegating.contains(&child.meta.id)
                            && (fields["organization"].is_null()
                                || fields["organizedWith"] == parent)
                    }
                };
                if eligible {
                    pending.push(&child.meta.id);
                    result.push(child.id());
                }
            }
        }
        result
    }

    pub(in crate::runtime) fn organization_ids(
        &self,
        id: &str,
        state: &tuki_protocol::ThreadOrganization,
    ) -> Result<Vec<String>> {
        use tuki_protocol::ThreadOrganization::*;
        let jobs = self.jobs.thread_ids();
        let t = self.threads.get(id).ok_or("Unknown thread")?;
        if t.composer.is_some()
            || t.meta.fields["archived"] == true
            || t.meta.fields["sideChat"] == true
        {
            return Err("Choose a saved, active thread.".into());
        }
        match *state {
            Active => (),
            _ if t.needs_attention(false) => return Err("Answer the pending request first.".into()),
            Settled if t.schedule_active() || jobs.contains(id) => {
                return Err("Wait for this thread to finish.".into());
            }
            Snoozed { until: Some(until) } if until <= now() || until > MAX_WAKE_TIME => {
                return Err("Choose a future wake time.".into());
            }
            _ => (),
        }
        let include = if *state == Active {
            Descendants::OrganizedWithParent
        } else {
            Descendants::Finished
        };
        let mut ids = self.descendants(id, include, false, &jobs);
        ids.push(id.to_owned());
        Ok(ids)
    }

    pub(in crate::runtime) async fn organize(
        &mut self,
        store: &Store,
        id: &str,
        state: tuki_protocol::ThreadOrganization,
    ) -> Result<()> {
        let ids = self.organization_ids(id, &state)?;
        let active = state == tuki_protocol::ThreadOrganization::Active;
        let changes: Vec<_> = ids
            .iter()
            .map(|key| {
                let parent = (!active && key != id)
                    .then(|| self.threads[key].meta.fields["parentId"].clone());
                (key.clone(), parent)
            })
            .collect();
        self.save_organization(store, changes, state, None).await
    }

    // A new turn may already have reopened a parent inside Thread::add.
    // Reconcile those links and all due snoozes in one transaction.
    pub(in crate::runtime) async fn wake_threads(
        &mut self,
        store: &Store,
        now: u64,
    ) -> Result<bool> {
        let mut links = HashMap::<&str, Vec<&str>>::new();
        let mut pending = Vec::new();
        for t in self.threads.values() {
            let fields = &t.meta.fields;
            let state = &fields["organization"];
            if state.is_null() || fields["archived"] == true {
                continue;
            }
            let id = t.meta.id.as_str();
            if state["until"].as_u64().is_some_and(|at| at <= now) || t.needs_attention(false) {
                pending.push(id);
            } else if let Some(parent) = fields["organizedWith"].as_str()
                && fields["parentId"] == parent
                && let Some(owner) = self.threads.get(parent)
            {
                if owner.meta.fields["organization"].is_null() {
                    pending.push(id);
                } else {
                    links.entry(parent).or_default().push(id);
                }
            }
        }
        if pending.is_empty() {
            return Ok(false);
        }
        let mut changes = vec![];
        while let Some(id) = pending.pop() {
            changes.push((id.to_owned(), None));
            pending.extend(links.remove(id).unwrap_or_default());
        }
        self.save_organization(
            store,
            changes,
            tuki_protocol::ThreadOrganization::Active,
            Some(now),
        )
        .await?;
        Ok(true)
    }

    async fn save_organization(
        &mut self,
        store: &Store,
        changes: Vec<(String, Option<serde_json::Value>)>,
        state: tuki_protocol::ThreadOrganization,
        deadline: Option<u64>,
    ) -> Result<()> {
        let active = state == tuki_protocol::ThreadOrganization::Active;
        let at = now();
        self.update_thread_fields(
            store,
            changes
                .into_iter()
                .map(|(key, parent)| {
                    let fields = &self.threads[&key].meta.fields;
                    let woke = deadline.and_then(|now| {
                        fields["organization"]["until"]
                            .as_u64()
                            .filter(|at| *at <= now && fields["organizedWith"].is_null())
                    });
                    (
                        key,
                        json!({
                            "wokeAt": woke,
                            "organization": (!active).then_some(&state),
                            "organizedWith": parent,
                            "settledReason": null,
                            "settleAfter": at,
                        }),
                    )
                })
                .collect(),
        )
        .await
    }

    pub(in crate::runtime) fn family(
        &self,
        id: &str,
        change: &Change,
        local: bool,
    ) -> Result<HashSet<String>> {
        let jobs = self.jobs.thread_ids();
        let mut ids = HashSet::from([id.to_owned()]);
        if let Change::Archive(archived) = change {
            let include = if *archived {
                Descendants::Finished
            } else {
                Descendants::ArchivedWithParent
            };
            ids.extend(self.descendants(id, include, local, &jobs));
        }
        for side in self
            .threads
            .values()
            .filter(|t| t.meta.fields["sideChat"] == true)
        {
            let Some(owner) = side.meta.fields["parentId"]
                .as_str()
                .filter(|p| ids.contains(*p))
            else {
                continue;
            };
            if side.meta.workspace != self.threads[owner].meta.workspace {
                return Err("Side chat belongs to another project.".into());
            }
            ids.insert(side.id());
        }
        Ok(ids)
    }

    fn require_idle(&self, ids: &HashSet<String>) -> Result<()> {
        if !ids.is_disjoint(&self.jobs.thread_ids()) {
            return Err(
                "Finish or cancel queued and running jobs before archiving or deleting.".into(),
            );
        }
        if ids.iter().any(|key| self.threads[key].schedule_active()) {
            return Err(
                "Stop this turn and any running side chats or background work before archiving or deleting.".into(),
            );
        }
        Ok(())
    }

    pub(in crate::runtime) fn needs_replacement(&self, id: &str, change: &Change) -> bool {
        if matches!(change, Change::Archive(false)) {
            return false;
        }
        let mut ids = HashSet::from([id.to_owned()]);
        if matches!(change, Change::Archive(true)) {
            // A job can finish before the archive commits. Allow for its child moving too.
            ids.extend(self.descendants(id, Descendants::Finished, false, &HashSet::new()));
        }
        !self.visible_threads().any(|t| !ids.contains(&t.meta.id))
    }

    // Keep the last visible conversation until the replacement is durable.
    pub(in crate::runtime) async fn change_history(
        &mut self,
        store: &Store,
        viewer: Option<&mut Viewer>,
        id: &str,
        change: Change,
        scratch: Option<tuki_protocol::ProjectFolder>,
        boards: crate::storage::BoardVersions,
    ) -> Result<()> {
        let t = self.thread(id)?;
        if let Change::Archive(archived) = change
            && t.meta.fields["archived"].as_bool().unwrap_or(false) == archived
        {
            return Ok(());
        }
        let workspace = t.meta.workspace.clone();
        let parent = t.meta.fields["parentId"].as_str().map(str::to_owned);
        let ids = self.family(id, &change, viewer.is_none())?;
        self.require_idle(&ids)?;
        if viewer.is_some()
            && !matches!(change, Change::Archive(false))
            && (ids.len() != boards.len() || !ids.iter().all(|key| boards.contains_key(key)))
        {
            return Err("This thread changed. Close and review it again.".into());
        }
        if matches!(change, Change::Delete) {
            let impact = self.thread_impact(id)?;
            if impact.remote_tasks > 0 {
                return Err("Wait for remote work to finish before deleting this thread.".into());
            }
            if impact.unfinished > 0 {
                return Err(
                    "Complete or cancel unfinished tasks before deleting this thread.".into(),
                );
            }
        }
        let next = if !self.visible_threads().any(|t| !ids.contains(&t.meta.id))
            && !matches!(change, Change::Archive(false))
        {
            let folder = scratch.ok_or("Missing scratch folder.")?;
            self.check_removal(&folder.root)?;
            let thread = self.compose_thread(folder.root.clone(), None, json!({}))?;
            Some((folder, thread))
        } else {
            None
        };
        let replacement = next
            .as_ref()
            .map(|(folder, thread)| (folder.clone(), json!(thread.meta)));
        match change {
            Change::Archive(archived) => {
                let mut pauses = vec![];
                if archived {
                    for task in self.schedules.values() {
                        if task.enabled
                            && task
                                .spec
                                .thread_id
                                .as_ref()
                                .is_some_and(|id| ids.contains(id))
                        {
                            let mut paused = task.clone();
                            crate::runtime::schedules::pause_task(
                                &mut paused,
                                "The scheduled thread was archived.",
                            );
                            pauses.push(paused);
                        }
                    }
                }
                store
                    .run(ArchiveThreads {
                        schedules: pauses.iter().map(|task| json!(task)).collect(),
                        ids: ids.iter().cloned().collect(),
                        boards,
                        owner: id.to_owned(),
                        archived,
                        replacement,
                    })
                    .await?;
                for task in pauses {
                    self.schedules.insert(task.id.clone(), task);
                }
                for key in &ids {
                    let t = self.thread(key)?;
                    t.disconnect();
                    if archived {
                        t.wake_epoch += 1;
                        t.meta.fields["githubFollowups"] = serde_json::Value::Null;
                    }
                    t.meta.fields["archived"] = json!(archived);
                    t.archive_revision = uuid();
                    if archived && key != id && t.meta.fields["sideChat"] != true {
                        t.meta.fields["archivedWith"] = t.meta.fields["parentId"].clone();
                    } else if let Some(fields) = t.meta.fields.as_object_mut() {
                        fields.remove("archivedWith");
                    }
                    if archived && t.meta.fields["quotaPause"].is_object() {
                        t.clear_interruption();
                    }
                    t.organization_revision = uuid();
                }
            }
            Change::Delete => {
                store
                    .run(Remove {
                        ids: ids.iter().cloned().collect(),
                        boards,
                        parent: parent.clone(),
                        replacement,
                    })
                    .await?;
                for key in &ids {
                    self.threads.remove(key);
                    crate::runtime::attachments::delete(key).await;
                }
                for other in self.threads.values_mut() {
                    if other.meta.fields["parentId"]
                        .as_str()
                        .is_some_and(|p| ids.contains(p))
                    {
                        other.meta.fields["parentId"] = json!(parent);
                        if let Some(fields) = other.meta.fields.as_object_mut() {
                            fields.remove("organizedWith");
                            fields.remove("archivedWith");
                        }
                        if let Some(origin) = other.meta.fields["forkOrigin"].as_object_mut() {
                            origin.remove("excerpt");
                        }
                    }
                }
            }
        }
        self.resource_revision = uuid();
        if let Some((folder, thread)) = next {
            self.publish_folder(folder, Some(thread));
        }
        if let Some(viewer) = viewer
            && !matches!(change, Change::Archive(false))
            && ids.contains(&viewer.selected)
        {
            viewer.selected = self
                .after_removal(&workspace)
                .ok_or("Missing conversation.")?;
        }
        Ok(())
    }

    pub(in crate::runtime) fn after_removal(&self, workspace: &str) -> Option<String> {
        let project = self.primary_folder(workspace);
        self.visible_threads()
            .max_by_key(|t| {
                (
                    t.meta.workspace == workspace,
                    project.is_some() && self.primary_folder(&t.meta.workspace) == project,
                    t.meta.fields["updated"].as_u64(),
                    &t.meta.id,
                )
            })
            .map(Thread::id)
    }

    pub(in crate::runtime) fn new_fork(
        &mut self,
        id: &str,
        cursor: Option<&str>,
    ) -> Result<Thread> {
        let t = self.thread(id)?;
        t.require_fork(cursor)?;
        // Keep the original identity even when deleting a parent reparents its
        // children. Only a reviewed user message can seed the new draft.
        let boundary = cursor
            .and_then(|key| t.checkpoint(key))
            .map(|(point, position)| (position, point["before"] == true));
        let excerpt = t.entries[t.session_start()..]
            .iter()
            .rev()
            .filter(|entry| {
                boundary.is_none_or(|(pos, before)| {
                    entry.position < pos || (!before && entry.position == pos)
                })
            })
            .find_map(super::Entry::fork_excerpt);
        let root = t.meta.workspace.clone();
        let provider = t.meta.provider.clone();
        let extra = json!({
            "setup": t.meta.fields["setup"],
            "title": format!("Fork of {}", string(&t.meta.fields["title"])?),
            "parentId": id,
            "forkOrigin": {"threadId":id, "checkpoint":cursor.is_some(), "excerpt":excerpt},
            "pendingSession": {
                "type": if cursor.is_some() { "forkAt" } else { "fork" },
                "sessionId": t.meta.fields["sessionId"],
                "cursorId": cursor
            }
        });
        self.new_thread(root, Some(provider), extra)
    }

    pub(in crate::runtime) async fn save_fork_thread(
        &mut self,
        store: &Store,
        id: &str,
        mut fork: Thread,
        checkout: Option<&NewWorktree<'_>>,
    ) -> Result<String> {
        if let Some(tree) = checkout {
            fork.meta.workspace.clone_from(&tree.path);
            let parent = self.threads[id].meta.workspace.clone();
            self.save_checkout(
                store,
                id,
                json!(fork.meta),
                Some((&parent, None)),
                Some(&tree.branch),
                (fork.outbox_revision != 0).then(|| fork.saved_queue()),
            )
            .await?;
        } else {
            self.thread(id)?.save_fork(store, &fork).await?;
        }
        let fork_id = fork.id();
        self.threads.insert(fork_id.clone(), fork);
        Ok(fork_id)
    }
}

#[cfg(test)]
use crate::runtime::{Threads, Value};

#[test]
fn fork_rechecks_the_cursor_after_copying_files() -> Result<()> {
    let mut thread = Thread::new(
        json!({"id":"thread","workspace":"project","provider":"agent","canFork":true}),
        vec![],
        Value::Null,
    )?;
    thread.add(json!({"type":"user","messageId":"a","text":"First"}));
    thread.add(json!({"type":"user","messageId":"b","text":"Second"}));
    thread.chat.status = super::ThreadStatus::Ready;
    let cursor = |anchor: &str, before: bool| json!({"type":"cursor","cursorId":"c","anchor":anchor,"before":before,"fork":true});
    thread.content(cursor("user:a", true), false);
    let point = MessageCheckpoint {
        cursor_id: "c".into(),
        message_id: "a".into(),
        position: thread.entries[0].position,
        revision: thread.checkpoint_revision().unwrap(),
    };
    thread.check_fork_after_copy(&point, "project")?;
    assert!(thread.check_fork_after_copy(&point, "other").is_err());
    for moved in [cursor("user:b", true), cursor("user:a", false)] {
        thread.content(moved, false);
        thread.require_fork(Some(&point.cursor_id))?;
        assert_eq!(thread.checkpoint_revision().as_ref(), Some(&point.revision));
        assert!(thread.check_fork_after_copy(&point, "project").is_err());
    }
    Ok(())
}

#[test]
fn fork_excerpts_label_live_and_restored_delegation_notices() -> Result<()> {
    for (mut fields, expected) in [
        (
            json!({"wakeId":"question:request"}),
            "A delegated task needs input",
        ),
        (
            json!({"delegationNotice":"question"}),
            "A delegated task needs input",
        ),
        (
            json!({"wakeId":"remote:run","wakeChildren":["a"]}),
            "1 delegated task finished",
        ),
        (
            json!({"wakeId":"group","wakeChildren":["a","b"]}),
            "2 delegated tasks finished",
        ),
        (
            json!({"delegationNotice":"completion"}),
            "Delegated work finished",
        ),
        (json!({}), "A normal message"),
    ] {
        fields["type"] = json!("user");
        fields["position"] = json!(1);
        fields["text"] = json!("A normal message");
        let entry: super::Entry = serde_json::from_value(fields)?;
        assert_eq!(entry.fork_excerpt().as_deref(), Some(expected));
    }
    Ok(())
}

#[tokio::test]
async fn archive_and_restore_reject_a_side_chat_in_another_project() -> Result<()> {
    for archived in [false, true] {
        let store = Store::in_memory();
        let mut data = Data::default();
        for meta in [
            json!({"id":"owner","workspace":"first","provider":"agent"}),
            json!({"id":"parent","workspace":"first","provider":"agent","archived":archived}),
            json!({"id":"child","workspace":"second","provider":"agent","archived":archived,"sideChat":true,"parentId":"parent"}),
        ] {
            let mut thread = Thread::new(meta, vec![], Value::Null)?;
            thread.save(&store).await?;
            data.threads.insert(thread.id(), thread);
        }
        let before = store.run(Threads).await?;
        let result = data
            .change_history(
                &store,
                None,
                "parent",
                Change::Archive(!archived),
                None,
                Default::default(),
            )
            .await;
        assert_eq!(
            result.unwrap_err().to_string(),
            "Side chat belongs to another project."
        );
        assert_eq!(store.run(Threads).await?, before);
        for id in ["parent", "child"] {
            assert_eq!(data.threads[id].meta.fields["archived"], archived);
        }
    }
    Ok(())
}

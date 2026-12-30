//! Links belong to a specific durable receipt. They never control queue dispatch.
use super::{Result, Store, uuid};
use crate::runtime::{Data, agent_tools, delegation::task_thread};
use crate::storage::Operation::SaveTaskBlockers;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use tuki_protocol::{ArchivedBlocker, ProjectTask, TaskGraph, TaskSource, WorkEdit, WorkOwner};

const CHANGED: &str = "Tasks changed. Refresh the project tasks and try again.";

impl Data {
    pub(in crate::runtime) fn task_graph(&self, selected: &str, root: &str) -> Result<TaskGraph> {
        self.visible_tasks(selected, root, false)
    }

    pub(in crate::runtime) fn reviewed_tasks(
        &self,
        selected: &str,
        root: &str,
        revision: &str,
    ) -> Result<TaskGraph> {
        let graph = self.task_graph(selected, root)?;
        if graph.revision != revision {
            return Err(CHANGED.into());
        }
        Ok(graph)
    }

    pub(in crate::runtime) async fn edit_project_work(
        &mut self,
        store: &Store,
        root: &str,
        owner_id: &str,
        expected_owner: Option<WorkOwner>,
        mut edit: WorkEdit,
    ) -> Result<()> {
        if !self.threads.get(owner_id).is_some_and(|t| {
            self.folder(&t.meta.workspace).and_then(|f| f.id.as_ref())
                == self.folder(root).and_then(|f| f.id.as_ref())
        }) {
            return Err(CHANGED.into());
        }
        if let Some(expected) = expected_owner {
            let owner = self.thread(owner_id)?;
            if owner.meta.fields["title"] != expected.title
                || owner.meta.provider != expected.provider
                || owner.handoff_position() != expected.handoff_position
            {
                return Err("The destination changed. Choose the thread again.".into());
            }
        }
        if let WorkEdit::Delete { task_id } = &edit
            && self.used_as_blocker(task_id)
        {
            return Err("Remove this task as a blocker before deleting it.".into());
        }
        if let WorkEdit::Create { title } | WorkEdit::Rename { title, .. } = &mut edit {
            agent_tools::secrets::redact_text(title, 0, &mut 0);
        }
        self.thread(owner_id)?.edit_work(store, edit, false).await?;
        Ok(())
    }

    pub(in crate::runtime) fn agent_tasks(&self, selected: &str) -> Result<TaskGraph> {
        let root = &self.threads.get(selected).ok_or(CHANGED)?.meta.workspace;
        self.visible_tasks(selected, root, true)
    }

    fn visible_tasks(&self, selected: &str, root: &str, agent: bool) -> Result<TaskGraph> {
        self.check_project(root)?;
        if self.threads.get(selected).is_none_or(|t| {
            t.meta.workspace != root || (agent && t.meta.fields["archived"] == true)
        }) {
            return Err("Working folder changed.".into());
        }
        let project = self
            .folder(root)
            .and_then(|f| f.id.as_ref())
            .ok_or(CHANGED)?;
        let in_project =
            |path: &str| self.folder(path).and_then(|f| f.id.as_ref()) == Some(project);
        let delegated = agent && self.threads[selected].has_active_task();
        let mut tasks = Vec::new();
        let mut hidden = HashMap::new();
        for child in self.threads.values() {
            if !in_project(&child.meta.workspace) || (delegated && child.meta.id != selected) {
                continue;
            }
            if (!agent || child.meta.workspace == root)
                && (!agent || child.meta.fields["archived"] != true)
                && child.meta.fields["sideChat"] != true
                && child.composer.is_none()
            {
                child.append_work(&mut tasks, &mut hidden);
            }
            if delegated {
                tasks.retain(|task| child.own_work(&task.task_id));
                continue;
            }
            if !child.has_receipts {
                continue;
            }
            for entry in &child.entries {
                let Some(run) = &entry.task else { continue };
                // Workflow runs have no parent thread. For an isolated checkout the
                // original parent, not the checkout path, determines membership.
                let Some(parent) = self.threads.get(&run.owner) else {
                    continue;
                };
                // A grant in the parent folder does not allow another agent to
                // inspect an isolated checkout. Only the originating thread may see its run.
                if agent
                    && (parent.meta.workspace != root
                        || (child.meta.workspace != root && run.owner != selected))
                {
                    continue;
                }
                if !in_project(&parent.meta.workspace)
                    || (if agent {
                        self.task_target(&run.owner, &child.meta.id)
                    } else {
                        self.task_link(&run.owner, &child.meta.id)
                    })
                    .is_err()
                    || task_thread(&run.id)? != child.meta.id
                {
                    continue;
                }
                let title = run
                    .launch_title
                    .as_deref()
                    .or_else(|| child.meta.fields["title"].as_str())
                    .unwrap_or("Task");
                let status = child.task_display(entry, run).0;
                if (parent.meta.fields["archived"] == true || child.meta.fields["archived"] == true)
                    && !child.owns_active_task(&run.id)
                {
                    hidden.insert(&run.id, (title, status));
                    continue;
                }
                tasks.push(ProjectTask {
                    task_id: run.id.clone(),
                    child_id: child.id(),
                    parent_id: run.owner.clone(),
                    title: title.to_owned(),
                    time: run
                        .started
                        .or_else(|| entry.fields["time"].as_u64())
                        .unwrap_or_default(),
                    created: None,
                    status,
                    blockers: run.blockers.clone(),
                    source: Some(TaskSource::Delegation),
                    stage: None,
                    finished: run.finished,
                    waited_ms: run.waited_ms.or_else(|| {
                        child
                            .owns_active_task(&run.id)
                            .then(|| child.profile.live_timing().map(|x| x.2))
                            .flatten()
                    }),
                });
            }
        }
        tasks.sort_unstable_by(|a, b| b.time.cmp(&a.time).then_with(|| a.task_id.cmp(&b.task_id)));
        // The nonce also changes on remove + re-add, even when the visible graph
        // looks the same as a stale editor's copy.
        let mut digest = Sha256::new();
        digest.update(serde_json::to_vec(&(project, root))?);
        // Even an empty delegated list belongs to exactly one run.
        if delegated {
            digest.update(serde_json::to_vec(&self.threads[selected].active_task)?);
        }
        for task in tasks.iter().filter(|t| t.source != Some(TaskSource::Turn)) {
            digest.update(serde_json::to_vec(&(
                &task.task_id,
                &task.parent_id,
                self.threads[&task.parent_id].meta.fields["archived"] == true,
                &task.title,
                &task.status,
                &task.stage,
                &task.blockers,
            ))?);
            if let Some(nonce) = &self.threads[&task.child_id].task_revision {
                digest.update(nonce.as_bytes());
            }
        }
        // Only send archived prerequisites linked from a visible card. A missing
        // prerequisite counts as blocked, even if it was completed before archive.
        let mut archived = BTreeMap::new();
        if !hidden.is_empty() {
            for id in tasks.iter().flat_map(|t| &t.blockers) {
                if let Some((title, status)) = hidden.remove(id.as_str()) {
                    archived.insert(
                        id.clone(),
                        ArchivedBlocker {
                            title: title.to_owned(),
                            status,
                        },
                    );
                }
            }
        }
        if !archived.is_empty() {
            digest.update(serde_json::to_vec(&archived)?);
        }
        Ok(TaskGraph {
            revision: URL_SAFE_NO_PAD.encode(digest.finalize()),
            tasks,
            archived_blockers: (!archived.is_empty()).then_some(archived),
        })
    }

    pub(in crate::runtime) fn side_chats(&self, id: &str) -> Vec<String> {
        self.threads
            .values()
            .filter(|t| t.meta.fields["sideChat"] == true && t.meta.fields["parentId"] == id)
            .map(|t| t.meta.id.clone())
            .collect()
    }

    pub(in crate::runtime) fn thread_impact(
        &self,
        id: &str,
    ) -> Result<tuki_protocol::ThreadImpact> {
        self.visit_impact(id, |_, _, _| {})
    }

    pub(in crate::runtime::conversations) fn visit_impact(
        &self,
        id: &str,
        mut pending: impl FnMut(&str, &str, &str),
    ) -> Result<tuki_protocol::ThreadImpact> {
        let t = self.threads.get(id).ok_or("Unknown thread")?;
        let work = if self.is_scratch(&t.meta.workspace) || t.meta.fields["sideChat"] == true {
            &[][..]
        } else {
            t.meta.work.as_slice()
        };
        let mut tasks = work.len();
        let mut unfinished = 0;
        for item in work.iter().filter(|item| item.unfinished()) {
            pending(id, &item.id, &item.title);
            unfinished += 1;
        }
        let mut subthreads = 0;
        for child in self.threads.values() {
            if child.meta.fields["parentId"] == id && child.meta.fields["sideChat"] != true {
                subthreads += 1;
            }
            if !child.has_receipts {
                continue;
            }
            for run in child.entries.iter().filter_map(|entry| entry.task.as_ref()) {
                if (run.owner == id || child.meta.id == id)
                    && self.task_link(&run.owner, &child.meta.id).is_ok()
                {
                    tasks += 1;
                    if !matches!(
                        run.state,
                        super::State::Completed
                            | super::State::Structured(_)
                            | super::State::Cancelled
                    ) {
                        pending(
                            &child.meta.id,
                            &run.id,
                            run.launch_title.as_deref().unwrap_or("Delegated task"),
                        );
                    }
                    unfinished += usize::from(child.owns_active_task(&run.id));
                }
            }
        }
        Ok(tuki_protocol::ThreadImpact {
            tasks,
            unfinished,
            remote_tasks: self.remote_task_count(id),
            subthreads,
            checkout: None,
            settlement: None,
            board_readers: None,
        })
    }

    // Include archived work and delegated receipts outside the visible graph.
    fn used_as_blocker(&self, id: &str) -> bool {
        let linked = |links: &[String]| links.iter().any(|b| b == id);
        self.threads.values().any(|t| {
            t.meta.work.iter().any(|i| linked(&i.blockers))
                || (t.has_receipts
                    && t.entries
                        .iter()
                        .filter_map(|e| e.task.as_ref())
                        .any(|r| linked(&r.blockers) && self.threads.contains_key(&r.owner)))
        })
    }

    // Follow even temporarily hidden links. Unarchiving a task must not
    // complete a cycle that was accepted while it was hidden.
    fn reaches(&self, from: &str, target: &str) -> bool {
        let mut stack = vec![from];
        let mut visited = HashSet::new();
        while let Some(id) = stack.pop() {
            if id == target {
                return true;
            }
            if visited.insert(id)
                && let Ok(child) = task_thread(id)
                && let Some(t) = self.threads.get(child)
            {
                if let Some(item) = t.meta.work.iter().find(|i| i.id == id) {
                    stack.extend(item.blockers.iter().map(String::as_str));
                    continue;
                }
                if let Some(run) = t
                    .entries
                    .iter()
                    .filter_map(|e| e.task.as_ref())
                    .find(|r| r.id == id)
                {
                    stack.extend(run.blockers.iter().map(String::as_str));
                }
            }
        }
        false
    }

    pub(in crate::runtime) async fn set_task_blocker(
        &mut self,
        store: &Store,
        graph: &TaskGraph,
        task_id: &str,
        blocker_id: String,
        blocked: bool,
    ) -> Result<()> {
        let task = graph
            .tasks
            .iter()
            .find(|t| t.task_id == task_id)
            .ok_or(CHANGED)?;
        if task.source == Some(TaskSource::Turn)
            || self.threads[&task.parent_id].meta.fields["archived"] == true
        {
            return Err(CHANGED.into());
        }
        if blocked {
            if !graph.tasks.iter().any(|t| {
                t.task_id == blocker_id
                    && t.source != Some(TaskSource::Turn)
                    && self.threads[&t.parent_id].meta.fields["archived"] != true
            }) {
                return Err(CHANGED.into());
            }
            if self.reaches(&blocker_id, task_id) {
                return Err("This dependency would create a cycle.".into());
            }
            if task.blockers.len() >= 64 {
                return Err("A task can have up to 64 blockers.".into());
            }
        }
        if task.blockers.contains(&blocker_id) == blocked {
            return Err(CHANGED.into());
        }
        let child = self.thread(&task.child_id)?;

        let mut blockers = task.blockers.clone();
        if blocked {
            blockers.push(blocker_id);
        } else {
            blockers.retain(|id| id != &blocker_id);
        }
        if task.source != Some(TaskSource::Delegation) {
            let mut work = child.meta.work.clone();
            work.iter_mut()
                .find(|i| i.id == task_id)
                .ok_or(CHANGED)?
                .blockers = blockers;
            return child.commit_work(store, work).await;
        }
        let (index, entry, _) = child
            .find_task(&task.parent_id, task_id, None)
            .ok_or(CHANGED)?;
        // Do not dispatch a saved queue or retransmit the agent's final answer
        // to every viewer when only the graph changed.
        store
            .run(SaveTaskBlockers {
                thread: task.child_id.clone(),
                position: entry.position,
                task: task_id.to_owned(),
                blockers: blockers.clone(),
            })
            .await?;
        child.entries[index].task.as_mut().ok_or(CHANGED)?.blockers = blockers;
        child.task_revision = Some(uuid());
        Ok(())
    }
}

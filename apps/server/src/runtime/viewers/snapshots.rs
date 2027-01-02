//! One snapshot per connection, then replacements for changed sections.
//! Phones initially receive only the end of each selected or watched transcript.
//! Transcript revisions survive coalesced notifications and position reuse.
use crate::runtime::{
    Arc, Composer, Data, HashMap, Hub, LabFeature, Result, Thread, Value, Viewer, ViewerRole,
    delegation, json, phones,
};
use std::hash::{DefaultHasher, Hash, Hasher};
use tuki_protocol::{ChatPatch, EntryPatch, ProjectFolder, ScheduledTask, WorkspacePatch};

impl Data {
    pub(in crate::runtime) fn visible_projects(
        &self,
        visible_composer: impl Fn(&str) -> bool,
    ) -> (Vec<&String>, Vec<&tuki_protocol::ProjectFolder>) {
        let hidden: std::collections::HashSet<_> = self
            .threads
            .values()
            .filter(|t| !visible_composer(&t.meta.id))
            .filter_map(|t| t.pending_folder.as_ref().map(|f| &f.root))
            .collect();
        (
            self.projects
                .iter()
                .filter(|p| !hidden.contains(p))
                .collect(),
            self.folders
                .iter()
                .filter(|f| !hidden.contains(&f.root))
                .collect(),
        )
    }
}

#[derive(Default)]
pub(in crate::runtime) struct Previous {
    alert_cursor: Option<u64>,
    local_waits: HashMap<String, String>,
    main: Transcript,
    side: Transcript,
    other_side: Transcript,
    jobs_revision: Option<u64>,
    resource_revision: Option<String>,
    git_revisions: Option<HashMap<String, String>>,
    task_signal: Option<u64>,
    hosts: Option<super::hosts::Sent>,
    projects: Option<Vec<String>>,
    folders: Option<Vec<ProjectFolder>>,
    project_snoozes: Option<HashMap<String, tuki_protocol::ProjectSnooze>>,
    unavailable_folders: Option<Vec<String>>,
    automated_worktrees: Option<Vec<String>>,
    hidden_thread_ids: Option<Vec<String>>,
    schedules: Option<Vec<ScheduledTask>>,
    pending_boards: Option<Vec<tuki_protocol::PendingBoard>>,
    agents: Option<Value>,
    preferences: Option<Value>,
    model_previews: Option<Value>,
    #[cfg(test)]
    builds: usize,
    threads: HashMap<String, SentSummary>,
    workflow_revisions: Option<Vec<String>>,
    model_generation: u64,
}

struct SentSummary {
    revision: SummaryRevision,
    value: Value,
}

// Only metadata has a single writer interface. Derive the rest from live
// state, including status changes that don't touch the saved thread.
#[derive(PartialEq)]
struct SummaryRevision {
    metadata: u64,
    busy: bool,
    waiting: bool,
    request: Option<String>,
    reply_state: (u64, u64, u64, bool, usize),
    reply: Option<Arc<str>>,
    background: bool,
    transient: bool,
    no_history: bool,
    attachments: bool,
    outbox_revision: u64,
    plan: u32,
    diff: u32,
    share: u32,
    preview: bool,
    history: Option<(u64, usize)>,
}

#[derive(Default)]
struct Transcript {
    activity: Vec<tuki_protocol::LiveJob>,
    window: Option<HistoryWindow>,
    reset_window: bool,
    // Parent link row to last known child receipt row, never cached content.
    links: std::collections::BTreeMap<usize, Option<usize>>,
    instance: u64,
    selected: String,
    chat: Value,
    start: usize,
    entries: Vec<Option<(i64, u64)>>,
    #[cfg(test)]
    scans: usize,
    transcript_revision: u64,
    outbox: Option<u64>,
}

const HISTORY_PAGE: usize = 100;

struct HistoryWindow {
    instance: u64,
    end: usize,
}

impl Previous {
    pub(in crate::runtime) fn select_window(&mut self, thread: &Thread, focus: Option<usize>) {
        let latest = thread.entries.len().saturating_sub(HISTORY_PAGE);
        let window = focus.filter(|&i| i < latest).map(|i| HistoryWindow {
            instance: thread.instance,
            end: i.saturating_sub(HISTORY_PAGE / 2).min(latest) + HISTORY_PAGE,
        });
        self.main.reset_window = self.main.window.is_some() || window.is_some();
        self.main.window = window;
    }

    pub(in crate::runtime) fn load_history(
        &mut self,
        id: &str,
        before: usize,
        all: bool,
    ) -> Result<()> {
        let transcript = [&mut self.main, &mut self.side, &mut self.other_side]
            .into_iter()
            .find(|page| {
                page.selected == id
                    && (before > 0 || (all && page.window.is_some()))
                    && before == page.start
            })
            .ok_or("History changed. Open the conversation again.")?;
        if all {
            transcript.window = None;
        }
        transcript.prepend(if all {
            0
        } else {
            before.saturating_sub(HISTORY_PAGE)
        });
        Ok(())
    }

    // The editor applied the draft optimistically. A submit can clear it before
    // the next broadcast, leaving the server summary equal to its previous value.
    pub(in crate::runtime) fn invalidate_draft(&mut self, id: &str) {
        // Keep membership so a concurrent deletion still emits a tombstone.
        if let Some(summary) = self.threads.get_mut(id) {
            summary.value["draft"] = Value::Null;
        }
    }
}

fn changed<T: Clone + PartialEq>(previous: &mut Option<T>, next: T) -> Option<T> {
    if previous.as_ref() == Some(&next) {
        return None;
    }
    *previous = Some(next.clone());
    Some(next)
}

impl Viewer {
    // Navigation normally discards an empty composer. An approved action still
    // needs its project and checkout identity until it starts or is cancelled.
    pub(super) fn release_idle_composers(&mut self, data: &mut Data) {
        self.dictation_drafts
            .retain(|id| data.threads.get(id).is_some_and(|t| t.composer.is_some()));
        self.held_composers.retain(|id| {
            if *id == self.selected {
                return false;
            }
            if self.dictation_drafts.contains(id)
                || self.pending_actions.values().any(|a| a.thread == *id)
            {
                return true;
            }
            if data
                .threads
                .get(id)
                .and_then(|t| t.composer.as_ref())
                .is_some_and(|c| c.owned_by(&Arc::downgrade(&self.connection)))
            {
                data.discard_composer(id);
            }
            false
        });
    }
}

impl Hub {
    pub(in crate::runtime) async fn view(
        self: &Arc<Self>,
        v: &mut Viewer,
    ) -> WorkspacePatch<Value> {
        let mut d = self.data.lock().await;
        let old = &v.previous.main.selected;
        if old != &v.selected {
            v.search = None;
            if d.threads
                .get(old)
                .and_then(|t| t.composer.as_ref())
                .is_some_and(|c| c.owned_by(&Arc::downgrade(&v.connection)))
            {
                v.held_composers.push(old.clone());
            }
            if let Some(owner) = d
                .threads
                .get_mut(&v.selected)
                .and_then(|t| t.composer.as_mut())
            {
                if let Composer::Owned(previous) = owner
                    && previous.upgrade().is_none()
                {
                    *previous = Arc::downgrade(&v.connection);
                } else if !owner.owned_by(&Arc::downgrade(&v.connection)) {
                    v.selected = d.latest(None).unwrap_or_default();
                }
            }
        }
        v.release_idle_composers(&mut d);
        if !d.threads.contains_key(&v.selected) {
            let previous = v
                .previous
                .threads
                .get(&v.selected)
                .and_then(|t| t.value["workspace"].as_str())
                .unwrap_or_default();
            v.selected = d.after_removal(previous).unwrap_or_default();
        }
        let Some(t) = d.threads.get(&v.selected) else {
            return WorkspacePatch::default();
        };
        let prev = &mut v.previous;
        let phone = v.role.phone().is_some();
        let workspace = v.role.phone().is_some_and(phones::Grant::workspace);
        let can_settle = workspace || v.role.phone().is_none_or(|g| g.host.is_none());
        let visible_composer = |id: &str| id == v.selected || v.dictation_drafts.contains(id);
        let (projects, folders) = d.visible_projects(visible_composer);
        // Phones and viewers with Lab features off don't receive automation definitions.
        let mut automated = Vec::new();
        if !d.schedules.is_empty() || !d.workflows.is_empty() {
            let roots: std::collections::HashSet<_> = d
                .schedules
                .values()
                .map(|s| &s.spec.root)
                .chain(d.workflows.values().map(|w| &w.root))
                .collect();
            for folder in &folders {
                if folder.kind == tuki_protocol::ProjectFolderKind::Worktree
                    && roots.contains(&folder.root)
                {
                    automated.push(folder.root.clone());
                }
            }
        }
        let mut view = WorkspacePatch {
            managed_projects: if !phone && prev.projects.is_none() {
                crate::paths::get()
                    .managed
                    .as_ref()
                    .and_then(|p| p.join("projects").to_str().map(str::to_owned))
            } else {
                None
            },
            unavailable_folders: changed(
                &mut prev.unavailable_folders,
                projects
                    .iter()
                    .filter(|root| d.unavailable_folders.contains(**root))
                    .map(|root| (*root).clone())
                    .collect(),
            ),
            automated_worktrees: changed(&mut prev.automated_worktrees, automated),
            projects: changed(&mut prev.projects, projects.into_iter().cloned().collect()),
            project_snoozes: changed(
                &mut prev.project_snoozes,
                folders
                    .iter()
                    .filter(|f| f.primary)
                    .filter_map(|f| {
                        let id = f.id.as_ref()?;
                        let row = d.preferences["projectSnoozes"].get(id)?;
                        row.get("type")?;
                        Some((id.clone(), serde_json::from_value(row.clone()).ok()?))
                    })
                    .collect(),
            ),
            project_folders: changed(&mut prev.folders, folders.into_iter().cloned().collect()),
            agents: changed(&mut prev.agents, d.installed()),
            hosts: if v.role.phone().is_some_and(|grant| grant.host.is_some()) {
                None
            } else {
                self.hosts_view(&mut prev.hosts)
            },
            ..Default::default()
        };
        if !d.git_revisions.is_empty() || prev.git_revisions.is_some() {
            let mut revisions = HashMap::new();
            let mut include = |root: &str| {
                if let Some(revision) = d.git_revisions.get(root) {
                    revisions.insert(root.to_owned(), revision.clone());
                }
            };
            include(&t.meta.workspace);
            if !phone
                && let Some(rows) =
                    d.preferences["trackedRepositories"][&t.meta.workspace].as_array()
            {
                for row in rows {
                    if let Some(root) = row["path"].as_str() {
                        include(root);
                    }
                }
            }
            view.git_revisions = changed(&mut prev.git_revisions, revisions);
        }
        // Only removing and reopening folders changes which durable threads are hidden.
        if view.project_folders.is_some() {
            let mut ids: Vec<_> = d.removed_threads().map(Thread::id).collect();
            ids.sort_unstable();
            view.hidden_thread_ids = changed(&mut prev.hidden_thread_ids, ids);
        }
        // Only the owner can answer a request.
        if matches!(v.role, ViewerRole::Owner) {
            view.pending_boards = changed(
                &mut prev.pending_boards,
                self.pending_boards(|id| {
                    d.threads
                        .get(id)
                        .is_some_and(|t| t.meta.fields["archived"] != true)
                }),
            );
        }
        if !phone {
            view.jobs = self.app.jobs.patch(&mut prev.jobs_revision);
            view.resource_revision =
                changed(&mut prev.resource_revision, d.resource_revision.clone());
            if prev.model_generation != d.models.generation
                || prev
                    .model_previews
                    .as_ref()
                    .is_none_or(|models| models["workspace"] != t.meta.workspace)
            {
                view.model_previews = changed(
                    &mut prev.model_previews,
                    d.model_previews(&t.meta.workspace),
                );
                prev.model_generation = d.models.generation;
            }
            let schedules = if d.lab_enabled(LabFeature::ScheduledTasks) {
                d.schedules.values().cloned().collect()
            } else {
                vec![]
            };
            view.schedules = changed(&mut prev.schedules, schedules);
            // Avoid serializing templates and checkpoint history on every streamed token.
            let enabled = d.lab_enabled(LabFeature::Workflows);
            let workflows = d.workflows.values().filter(|_| enabled);
            let revisions = workflows.clone().map(|w| w.revision.clone()).collect();
            if prev.workflow_revisions.as_ref() != Some(&revisions) {
                view.workflows = Some(workflows.cloned().collect());
                prev.workflow_revisions = Some(revisions);
            }
        }
        // Explicit host commands last for the connection. Saved installations can change.
        if prev.main.selected.is_empty() {
            view.remote_access = v.role.phone().map(phones::Grant::access);
            view.supports_visibility = Some(true);
            view.builtin_providers = Some(d.configured.iter().map(|id| id.to_string()).collect());
        }
        let mut preferences = d.preferences.clone();
        if phone {
            phones::filter_preferences(&mut preferences);
        } else {
            let fields = preferences.as_object_mut().unwrap();
            fields.remove("projectSnoozes");
            fields.remove("projectActions");
            fields.remove("unattendedActions");
            fields.remove("worktreeIncludes");
        }
        view.preferences = changed(&mut prev.preferences, preferences);
        let mut updates = std::collections::BTreeMap::new();
        let mut task_signal = DefaultHasher::new();
        if !phone {
            // Remote work affects deletion even though it has no local board card.
            for task in d.remote_tasks.iter().filter_map(std::sync::Weak::upgrade) {
                ("remote", &task.owner).hash(&mut task_signal);
            }
        }
        // Only ambiguous local destinations need a user prompt preview.
        // Conversation rows use a separate bounded excerpt of the agent reply.
        let mut titles = HashMap::new();
        let projects: HashMap<_, _> = d
            .folders
            .iter()
            .filter_map(|folder| Some((folder.root.as_str(), folder.id.as_deref()?)))
            .collect();
        let group = |root: &str| projects.get(root).copied();
        if !phone {
            for thread in d.threads.values() {
                if thread.searchable_in(&thread.meta.workspace)
                    && let Some(title) = thread.meta.fields["title"].as_str()
                {
                    let root = thread.meta.workspace.as_str();
                    *titles
                        .entry((group(root).unwrap_or(root), title))
                        .or_insert(0usize) += 1;
                }
            }
        }
        for (id, thread) in &d.threads {
            if thread.composer.is_some() && !visible_composer(id) {
                continue;
            }
            let meta = &thread.meta;
            let busy = thread.busy_including_scheduled_work();
            let waiting = thread.needs_attention(phone);
            // Task graph changes can be independent of the visible summary.
            if !phone {
                if thread.meta.fields["archived"] == true {
                    id.hash(&mut task_signal);
                }
                if thread.busy() || !thread.meta.work.is_empty() {
                    id.hash(&mut task_signal);
                    thread.turn.hash(&mut task_signal);
                    thread.profile.activity_label().hash(&mut task_signal);
                    busy.hash(&mut task_signal);
                    waiting.hash(&mut task_signal);
                }
                if let Some(revision) = &thread.task_revision {
                    revision.hash(&mut task_signal);
                    thread.meta.fields["title"].as_str().hash(&mut task_signal);
                    thread.meta.workspace.hash(&mut task_signal);
                    if thread.has_active_task() {
                        std::mem::discriminant(&thread.chat.status).hash(&mut task_signal);
                        waiting.hash(&mut task_signal);
                    }
                }
            }
            let preview = !phone
                && thread.searchable_in(&meta.workspace)
                && meta.fields["title"].as_str().is_some_and(|title| {
                    titles
                        .get(&(group(&meta.workspace).unwrap_or(&meta.workspace), title))
                        .copied()
                        .unwrap_or_default()
                        > 1
                });
            let request = thread.chat.permissions.first();
            let revision = SummaryRevision {
                reply_state: (
                    thread.instance,
                    thread.generation,
                    thread.turn,
                    thread.chat.paused,
                    thread.chat.permissions.len(),
                ),
                request: request.map(|p| p.alert_id.clone()),
                reply: thread.row_reply.as_ref().map(|(_, text)| text.clone()),
                metadata: meta.revision(),
                busy,
                waiting,
                background: !phone && thread.background_work(),
                transient: thread.composer.is_some(),
                no_history: thread.entries.is_empty()
                    && thread.outbox.queue.is_empty()
                    && thread.outbox.stash.is_empty()
                    && thread.outbox.pending.is_none()
                    && !meta.fields["pendingSession"].is_object(),
                attachments: !thread.outbox.images.is_empty(),
                outbox_revision: thread.outbox_revision,
                plan: thread.outbox.plan_revision,
                diff: thread.outbox.diff_revision,
                share: thread.outbox.last_share.as_ref().map_or(0, |s| s.revision),
                preview,
                history: (preview || meta.fields["parentId"].is_string())
                    .then_some((thread.transcript_revision, thread.entries.len())),
            };
            let branch = d.worktree_branches.get(&meta.workspace);
            let previous = prev.threads.get_mut(id);
            // Quota deadlines and fork excerpts depend on other threads and
            // the viewer's current selection. Always project those afresh.
            if let Some(sent) = &previous
                && sent.revision == revision
                && (sent.value["checkingDefaults"] == true) == thread.checking_defaults()
                && !sent.value["draft"].is_null()
                && (revision.history.is_none() || !thread.has_unsaved_entries())
                && meta.fields.get("quotaPause").is_none()
                && !meta.fields["forkOrigin"].is_object()
                && (phone || sent.value["worktreeBranch"].as_str() == branch.map(String::as_str))
                && (!can_settle
                    || sent.value["organizationRevision"] == thread.organization_revision)
                && (workspace
                    || sent.value["completedTurn"].as_str() == thread.completed_turn.as_deref())
            {
                continue;
            }
            #[cfg(test)]
            {
                prev.builds += 1;
            }
            let mut summary = meta.fields.clone();
            if let Some(fields) = summary.as_object_mut() {
                fields.remove("dismissedPulls");
                fields.remove("githubWakeTimes");
                if let Some(serde_json::Value::Object(states)) = fields.remove("githubFollowups") {
                    fields.insert(
                        "githubFollowing".into(),
                        json!(states.keys().collect::<Vec<_>>()),
                    );
                }
            }
            if let Some(fields) = summary.as_object_mut() {
                fields.remove("promptPreview");
                fields.remove("organizedWith");
                fields.remove("archivedWith");
                fields.remove("manualUnread");
                fields.remove("settleAfter");
            }
            if preview
                && let Some(text) = thread.entries.iter().rev().take(12).find_map(|e| {
                    let ("user", text) = e.visible_message()? else {
                        return None;
                    };
                    Some(text)
                })
            {
                summary["promptPreview"] = json!(text.chars().take(80).collect::<String>());
            }
            summary["id"] = json!(meta.id);
            summary["workspace"] = json!(meta.workspace);
            if let Some(branch) = branch {
                summary["worktreeBranch"] = json!(branch);
            }
            summary["provider"] = json!(meta.provider);
            if thread.checking_defaults() {
                summary["checkingDefaults"] = json!(true);
            }
            summary["draft"] = json!(meta.draft);
            summary["draftGeneration"] = json!(meta.draft_generation);
            summary["draftRevision"] = json!(meta.draft_revision);
            if thread.outbox.diff_revision != 0 {
                summary["diffRevision"] = json!(thread.outbox.diff_revision);
            }
            if !phone {
                // Null distinguishes a first share from a host without receipts.
                summary["lastShare"] = json!(thread.outbox.last_share);
            }
            if thread.outbox.plan_revision != 0 {
                summary["planRevision"] = json!(thread.outbox.plan_revision);
            }
            if !meta.draft_files.is_empty() {
                summary["draftFiles"] = json!(meta.draft_files);
            }
            let open = id == &v.selected || v.watching.iter().flatten().any(|side| side == id);
            if let Some(origin) = summary.get_mut("forkOrigin").and_then(Value::as_object_mut) {
                let source = origin.get("threadId").and_then(Value::as_str);
                if !open || !source.is_some_and(|key| d.threads.contains_key(key)) {
                    origin.remove("excerpt");
                }
            }
            if !open {
                summary.as_object_mut().unwrap().remove("quotaPause");
            } else if summary["quotaPause"].is_object() {
                summary["quotaPause"]["blocked"] = json!(thread.quota_blocked());
                if !phone {
                    let now = crate::runtime::now();
                    let limits: Vec<_> = d
                        .threads
                        .values()
                        .filter_map(|other| {
                            let pause = &other.meta.fields["quotaPause"];
                            if other.meta.workspace != thread.meta.workspace
                                || pause["resetAt"].as_u64()? <= now
                            {
                                return None;
                            }
                            Some((&other.meta.provider, pause["source"]["id"].as_str()?))
                        })
                        .collect();
                    summary["quotaPause"]["limited"] = json!(limits);
                }
                summary["quotaPause"]
                    .as_object_mut()
                    .unwrap()
                    .remove("contextPosition");
            }
            if phone {
                phones::filter_thread(&mut summary);
                if workspace && meta.fields["neverSettle"] == true {
                    summary["neverSettle"] = json!(true);
                }
                if let Some(reason) = meta.fields["settledReason"].as_str() {
                    summary["settledReason"] = if workspace {
                        json!(reason)
                    } else {
                        json!("Settled automatically")
                    };
                }
            }
            if summary["unread"] == true {
                summary["unreadRevision"] = json!(meta.revision().to_string());
            }
            if revision.no_history {
                summary["noHistory"] = json!(true);
            }
            if (!phone || workspace) && revision.outbox_revision != 0 {
                summary["outboxRevision"] = json!(revision.outbox_revision);
            }
            if revision.attachments {
                summary["hasAttachments"] = json!(true);
                if !phone || workspace {
                    summary["draftAttachmentIds"] = thread
                        .outbox
                        .images
                        .iter()
                        .map(|file| json!(file.id))
                        .collect();
                }
            }
            if revision.transient {
                summary["transient"] = json!(true);
            }
            summary.as_object_mut().unwrap().remove("sideContext");
            if (!phone || workspace)
                && summary["parentId"].is_string()
                && let Some((_, revision)) = thread.last_answer()
            {
                summary["answerRevision"] = json!(revision);
            }
            summary["busy"] = json!(busy);
            summary["waiting"] = json!(waiting);
            summary.as_object_mut().unwrap().remove("rowPreview");
            summary.as_object_mut().unwrap().remove("replyTarget");
            summary.as_object_mut().unwrap().remove("replyHint");
            if let Some((target, field)) = thread.row_target() {
                if let Some(question) = field {
                    summary["replyHint"] = Value::String(question.hint);
                }
                summary["replyTarget"] = Value::String(target);
            }
            if !revision.transient && meta.fields["archived"] != true {
                let excerpt = if waiting {
                    request.map(|p| {
                        if p.fields["type"] == "question" && p.fields["url"].is_null() {
                            crate::runtime::conversations::row_excerpt(
                                p.fields["message"].as_str().unwrap_or_default(),
                            )
                        } else {
                            "Needs approval".into()
                        }
                    })
                } else if !busy && let Some(reason) = meta.fields["agentFailure"]["text"].as_str() {
                    Some(crate::runtime::conversations::row_excerpt(reason))
                } else if !busy && meta.fields["turnFailed"] == true {
                    Some("Turn failed".into())
                } else {
                    revision.reply.as_deref().map(str::to_owned)
                };
                if let Some(text) = excerpt.filter(|text| !text.is_empty()) {
                    summary["rowPreview"] = Value::String(text);
                }
            }
            if revision.background {
                summary["backgroundWork"] = json!(true);
            }
            if can_settle {
                summary["organizationRevision"] = json!(thread.organization_revision);
            }
            if !workspace && let Some(marker) = &thread.completed_turn {
                summary["completedTurn"] = json!(marker);
                if thread.quiet_completion {
                    summary["quietCompletion"] = json!(true);
                }
            }
            if let Some(sent) = previous
                && sent.value == summary
            {
                sent.revision = revision;
                continue;
            }
            prev.threads.insert(
                id.clone(),
                SentSummary {
                    revision,
                    value: summary.clone(),
                },
            );
            updates.insert(id.clone(), Some(summary));
        }
        v.saved_drafts.retain(|id, _| d.threads.contains_key(id));
        prev.threads.retain(|id, _| {
            if d.threads
                .get(id)
                .is_some_and(|t| t.composer.is_none() || visible_composer(id))
            {
                return true;
            }
            updates.insert(id.clone(), None);
            false
        });
        if !phone
            && (changed(&mut prev.task_signal, task_signal.finish()).is_some()
                || view.project_folders.is_some())
        {
            view.task_graph_revision = Some(crate::runtime::uuid());
        }
        if !updates.is_empty() {
            view.threads = Some(updates);
        }
        let first = prev.alert_cursor.is_none();
        if let Some(mut events) = d.alerts.since(&mut prev.alert_cursor) {
            events.retain(|event| {
                prev.threads.contains_key(&event.thread_id) && d.accepts_alert(event)
            });
            if !events.is_empty() {
                view.alerts = Some(events);
            }
        }
        view.main = prev.main.patch(&d, t, true, phone, workspace);
        for ((transcript, patch), watch) in [
            (&mut prev.side, &mut view.side),
            (&mut prev.other_side, &mut view.other_side),
        ]
        .into_iter()
        .zip(&mut v.watching)
        {
            if let Some(side) = watch.as_ref().and_then(|id| d.threads.get(id))
                && side.composer.is_none()
                && side.meta.id != v.selected
                && side.meta.fields["archived"] != true
            {
                *patch = Some(transcript.patch(&d, side, false, phone, workspace));
            } else {
                *watch = None;
                *transcript = Transcript::default();
            }
        }
        if !phone && let Some(changes) = &view.threads {
            for id in changes.keys() {
                if let Some(event) = d.other_alert(id) {
                    let previous = prev.local_waits.insert(id.clone(), event.id.clone());
                    if !first && previous.as_ref() != Some(&event.id) {
                        view.alerts.get_or_insert_default().push(event);
                    }
                } else {
                    prev.local_waits.remove(id);
                }
            }
        }
        let open: Vec<_> = std::iter::once(&v.selected)
            .chain(v.watching.iter().flatten())
            .cloned()
            .collect();
        if let Some((_, visible, _)) = d
            .visible
            .iter_mut()
            .find(|(viewer, _, _)| viewer.as_ptr() == std::sync::Arc::as_ptr(&v.connection))
        {
            visible.retain(|id| open.contains(id));
        }
        d.predictions.viewing(&v.connection, open.clone());
        for id in &open {
            if let Some(t) = d.threads.get_mut(id) {
                // Once another viewer receives the composer it can keep private
                // work offline. Unwatching or disconnecting cannot undo that.
                if t.unused_side_chat_owner.as_ptr() != Arc::as_ptr(&v.connection) {
                    t.unused_side_chat_owner = std::sync::Weak::new();
                }
                t.reset_idle_timer();
            }
            self.predict(&mut d, id);
        }
        view
    }
}

impl Transcript {
    fn prepend(&mut self, start: usize) {
        // Preserve revision tracking for the rows already on the device.
        self.entries
            .splice(0..0, std::iter::repeat_n(None, self.start - start));
        self.start = start;
    }

    fn patch(
        &mut self,
        d: &Data,
        t: &Thread,
        selected: bool,
        phone: bool,
        workspace: bool,
    ) -> ChatPatch<Value> {
        let mut view = ChatPatch {
            selected: t.meta.id.clone(),
            ..Default::default()
        };
        let mut reset = std::mem::take(&mut self.reset_window)
            || self.selected != t.meta.id
            || self.instance != t.instance;
        if self
            .window
            .as_ref()
            .is_some_and(|w| w.instance != t.instance || w.end >= t.entries.len())
        {
            self.window = None;
            reset = true;
        }
        self.instance = t.instance;
        let latest = if phone {
            t.entries.len().saturating_sub(HISTORY_PAGE)
        } else {
            0
        };
        if reset {
            self.links.clear();
            self.entries.clear();
            self.start = self
                .window
                .as_ref()
                .map_or(latest, |w| w.end - HISTORY_PAGE);
            self.selected.clone_from(&t.meta.id);
            self.outbox = None;
        } else if latest < self.start {
            // A rewind can remove the entire visible page.
            self.prepend(latest);
        }
        let mut chat = json!(t.chat);
        if selected
            && !phone
            && let Some(revision) = t.checkpoint_revision()
        {
            chat["checkpointRevision"] = json!(revision);
        }
        if t.chat.status == tuki_protocol::ThreadStatus::Starting
            && (t.chat.resume_without_history
                || t.meta.fields["pendingSession"]["type"] == "import")
        {
            chat["importing"] = json!(true);
        }
        if let Some(turn) = t.steering_turn() {
            chat["steeringTurn"] = json!(turn);
            let eligible: Vec<_> = t
                .outbox
                .queue
                .iter()
                .filter(|item| t.can_steer_item(item))
                .map(|item| &item.id)
                .collect();
            // Presence also advertises that Submit understands steerTurn.
            chat["steerableQueue"] = json!(eligible);
        }
        if let Some((index, ticket)) = t.steering_ticket() {
            chat["steeringReview"] = json!({"id":t.outbox.queue[index].id, "ticket":ticket, "pending":t.awaiting_direction()});
        }
        // Selection can span session startup and the subsequent settings RPC.
        if let Some(requested) = &t.requested_model {
            chat["pendingModel"] = json!(requested);
        }
        if t.applying_model() {
            chat["applyingModel"] = json!(true);
        }
        if let Some(id) = t.suggested_draft_id() {
            chat["suggestedDraftId"] = json!(id);
        }
        if selected && !phone {
            if let Some(pending) = &t.chat.pending_workspace_tools {
                chat["pendingWorkspaceTools"] = json!(pending);
            }
            if let Some((id, owner, message, _)) = t.interrupted_task()
                && d.task_target(owner, &t.meta.id).is_ok()
                && delegation::check_target(t, owner).is_ok()
                && d.check_capacity(owner, 1).is_ok()
                && !t.busy()
                && t.outbox.queue.is_empty()
                && !t.chat.paused
            {
                chat["interruptedTask"] = json!({"taskId":id,"message":message});
            }
            if let Some(pending) = &t.message_approval {
                chat["agentMessageRequest"] = json!(pending.request);
            }
            if let Some(pending) = &t.github_approval {
                chat["githubRequest"] = json!(pending.request);
            }
            if let Some(request) = t.secret.as_ref().and_then(|s| s.pending()) {
                chat["secretRequest"] = json!(request);
            }
        } else {
            chat.as_object_mut()
                .expect("chat is an object")
                .remove("workspaceTools");
        }
        chat["canHandoff"] = json!(!phone && t.can_switch() && !d.has_running_children(&t.meta.id));
        if t.chat.paused && !t.outbox.queue.is_empty() && t.pending_handoff() {
            chat["resumeHistoryRecipient"] = json!(d.provider_name(&t.meta.provider));
        }
        if phone {
            phones::filter_chat(&mut chat, workspace);
        } else if let Some(account) = d
            .accounts
            .get(&(t.meta.provider.clone(), t.meta.workspace.clone()))
        {
            chat["accountState"] = account["state"].clone();
            chat["quota"] = account["quota"].clone();
        }
        if self.outbox != Some(t.outbox_revision) {
            let mut outbox = json!(t.outbox);
            if let Some(queue) = outbox["queue"].as_array_mut() {
                for item in queue {
                    item.as_object_mut().unwrap().remove("queuedAt");
                }
            }
            if t.outbox
                .queue
                .front()
                .is_some_and(|item| t.owns_active_task(&item.id))
            {
                outbox["queue"][0]["delegated"] = json!(true);
            }
            if let Some(revision) = t.queue_revision() {
                outbox["queueRevision"] = json!(revision);
            }
            view.outbox = Some(outbox);
            self.outbox = Some(t.outbox_revision);
        }
        let activity = t.live_jobs(phone);
        if reset || self.activity != activity {
            self.activity.clone_from(&activity);
            view.activity = Some(activity);
        }
        self.patch_rows(t, reset, phone, &mut view);
        if selected && !phone && !self.links.is_empty() {
            let mut tasks = self
                .links
                .iter_mut()
                .rev()
                .take(32)
                .filter_map(|(&i, hint)| {
                    let link = &t.entries[i].fields;
                    let mut summary = tuki_protocol::DelegatedTaskSummary {
                        task_id: link["taskId"].as_str()?.to_owned(),
                        child_id: link["childId"].as_str()?.to_owned(),
                        title: link["title"].as_str()?.to_owned(),
                        group_id: link["groupId"].as_str().map(str::to_owned),
                        status: tuki_protocol::DelegatedTaskStatus::Unavailable,
                        model: None,
                        preview: None,
                    };
                    if let Ok(child) = d.task_target(&t.meta.id, &summary.child_id) {
                        child.describe_task(&t.meta.id, &mut summary, hint);
                    }
                    Some(summary)
                })
                .collect::<Vec<_>>();
            tasks.reverse();
            chat["delegatedTasks"] = json!(tasks);
        }
        if reset || self.chat != chat {
            self.chat = chat.clone();
            view.chat = Some(chat);
        }
        view
    }

    fn patch_rows(&mut self, t: &Thread, reset: bool, phone: bool, view: &mut ChatPatch<Value>) {
        let end = self.window.as_ref().map_or(t.entries.len(), |w| w.end);
        let rows = &t.entries[self.start..end];
        let old_len = self.entries.len();
        if !reset
            && old_len == rows.len()
            && self.transcript_revision == t.transcript_revision
            && self.entries.first() != Some(&None)
        {
            return;
        }
        // The hint covers one publication only. A delayed viewer may have
        // missed earlier edits, and prepended pages still need every new row.
        let first = if !reset
            && self.entries.first() != Some(&None)
            && t.transcript_revision == self.transcript_revision + 1
        {
            t.changed_from.saturating_sub(self.start).min(old_len)
        } else {
            0
        };
        self.transcript_revision = t.transcript_revision;
        let mut changed = vec![];
        for (i, e) in rows.iter().enumerate().skip(first) {
            #[cfg(test)]
            {
                self.scans += 1;
            }
            let version = Some((e.position, e.revision));
            if self.entries.get(i) == Some(&version) {
                continue;
            }
            let mut row = json!(e);
            if let Some(version) = e.plan_version() {
                row["planVersion"] = Value::String(version);
            }
            if let Some(run) = row.get_mut("delegatedRun").and_then(Value::as_object_mut) {
                run.remove("blockers");
            }
            changed.push((i, row));
            if !phone {
                if e.fields["type"] == "delegation" && e.fields["taskId"].is_string() {
                    self.links.insert(i, None);
                } else {
                    self.links.remove(&i);
                }
            }
            if i < old_len {
                self.entries[i] = version;
            } else {
                self.entries.push(version);
            }
        }
        self.entries.truncate(rows.len());
        if old_len > rows.len() {
            self.links.split_off(&rows.len());
        }
        if reset || old_len != rows.len() || !changed.is_empty() {
            view.entries = Some(EntryPatch {
                later: self.window.as_ref().map(|_| true),
                start: phone.then_some(self.start),
                length: rows.len(),
                changed,
            });
        }
    }
}

#[cfg(test)]
mod delivery;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn receipt_hints_follow_moves_and_never_reveal_a_replacement() {
        let mut state = Data::default();
        state.projects.push("sample".into());
        let thread = |id: &str, entries| {
            Thread::new(
                json!({"id":id,"provider":"example","workspace":"sample"}),
                entries,
                Value::Null,
            )
            .unwrap()
        };
        state.threads.insert("parent".into(), thread("parent", vec![json!({
            "position":0,"type":"delegation","taskId":"child:1","childId":"child","title":"Review"
        })]));
        let receipt = |position: usize, id: &str, owner: &str, text: &str| {
            json!({
                "position":position,"type":"agent","text":text,
                "delegatedRun":{"id":id,"owner":owner,"state":"completed"}
            })
        };
        let mut rows = vec![receipt(0, "child:1", "parent", "First")];
        rows.extend((1..10_000).map(|i| json!({"position":i,"type":"agent","text":"Later"})));
        state.threads.insert("child".into(), thread("child", rows));
        let mut viewer = Transcript::default();
        let patch = |viewer: &mut Transcript, state: &Data| {
            json!(viewer.patch(state, &state.threads["parent"], true, false, false))
        };
        assert_eq!(
            patch(&mut viewer, &state)["chat"]["delegatedTasks"][0]["preview"],
            "First"
        );
        assert_eq!(viewer.links[&0], Some(0));
        assert_eq!(patch(&mut viewer, &state), json!({"selected":"parent"}));
        state.threads.insert(
            "child".into(),
            thread(
                "child",
                vec![
                    receipt(0, "child:2", "parent", "Different task"),
                    receipt(1, "child:1", "parent", "Moved"),
                ],
            ),
        );
        assert_eq!(
            patch(&mut viewer, &state)["chat"]["delegatedTasks"][0]["preview"],
            "Moved"
        );
        assert_eq!(viewer.links[&0], Some(1));
        state.threads.insert(
            "child".into(),
            thread(
                "child",
                vec![
                    receipt(0, "child:2", "parent", "Different task"),
                    receipt(1, "child:1", "other", "Different owner"),
                ],
            ),
        );
        let hidden = &patch(&mut viewer, &state)["chat"]["delegatedTasks"][0];
        assert_eq!(hidden["status"], "unavailable");
        assert!(hidden.get("preview").is_none());
    }

    #[test]
    fn recent_task_links_clear_after_rewind_and_stay_out_of_paired_snapshots() {
        let state = Data::default();
        let mut parent = Thread::new(
            json!({"id":"parent","provider":"example","workspace":"sample"}),
            (0..35).map(|position| json!({
                "position":position,"type":"delegation","taskId":format!("child:{position}"),
                "childId":"child","title":"Review"
            })).collect(),
            Value::Null,
        ).unwrap();
        let mut viewer = Transcript::default();
        let mut phone = Transcript::default();
        let initial = json!(viewer.patch(&state, &parent, true, false, false));
        let tasks = initial["chat"]["delegatedTasks"].as_array().unwrap();
        assert_eq!(tasks.len(), 32);
        assert_eq!(tasks[0]["taskId"], "child:3");
        assert_eq!(tasks[31]["status"], "unavailable");
        let paired = json!(phone.patch(&state, &parent, true, true, false));
        assert!(paired["chat"].get("delegatedTasks").is_none());
        assert_eq!(
            json!(viewer.patch(&state, &parent, true, false, false)),
            json!({"selected":"parent"})
        );
        parent.entries.clear();
        parent.transcript_revision += 1;
        let cleared = json!(viewer.patch(&state, &parent, true, false, false));
        assert!(cleared["chat"].is_object());
        assert!(cleared["chat"].get("delegatedTasks").is_none());
    }

    #[test]
    fn rewinding_past_the_phone_window_replaces_rows_and_clears_hidden_history() {
        let state = Data::default();
        let mut thread = Thread::new(
            json!({"id":"parent","provider":"example","workspace":"sample"}),
            (0..260)
                .map(|position| json!({"position":position, "type":if position == 0 {"user"} else {"agent"}}))
                .collect(),
            Value::Null,
        ).unwrap();
        let mut viewer = Previous::default();
        let initial = json!(viewer.main.patch(&state, &thread, true, true, false));
        assert_eq!(initial["entries"]["start"], 160);
        viewer.load_history("parent", 160, false).unwrap();
        thread.entries.truncate(2);
        thread.transcript_revision += 1;
        let patch = json!(viewer.main.patch(&state, &thread, true, true, false));
        assert_eq!(patch["entries"]["start"], 0);
        assert_eq!(patch["entries"]["length"], 2);
        assert_eq!(patch["entries"]["changed"][0][1]["position"], 0);
        assert_eq!(patch["entries"]["changed"][1][1]["position"], 1);
        assert!(viewer.load_history("parent", 60, true).is_err());
        let repeated = json!(viewer.main.patch(&state, &thread, true, true, false));
        assert_eq!(repeated, json!({"selected":"parent"}));
    }
}

//! Only explicit work and structured plan items have editable, durable identities.
//! A live turn is a fallback observation, never evidence a checklist was completed.
use super::{Deserialize, Result, Serialize, Store, Thread, Value, now, uuid};
use tuki_protocol::{
    DelegatedTaskStatus as Status, ProjectTask, TaskSource as Source, WorkEdit, WorkStatus as Stage,
};

const MAX_ITEMS: usize = 256;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::runtime) struct Item {
    pub(super) id: String,
    pub(super) title: String,
    source: Source,
    stage: Stage,
    created: u64,
    started: Option<u64>,
    #[serde(skip)]
    wait_baseline: u64,
    updated: u64,
    waited: u64,
    plan: Option<String>,
    pub(in crate::runtime) run: Option<String>,
    pub(super) blockers: Vec<String>,
}

impl Item {
    fn waiting(&self, at: u64, approval_ms: u64) -> u64 {
        self.waited.saturating_add(match self.stage {
            Stage::Waiting => at.saturating_sub(self.updated),
            Stage::Running if self.source != Source::Manual => {
                approval_ms.saturating_sub(self.wait_baseline)
            }
            _ => 0,
        })
    }
    fn transition(&mut self, stage: Stage, approval_ms: u64) {
        if self.stage == stage {
            return;
        }
        let at = now();
        self.waited = self.waiting(at, approval_ms);
        self.wait_baseline = approval_ms;
        if matches!(stage, Stage::Running | Stage::Waiting) {
            self.started.get_or_insert(at);
        }
        self.updated = at;
        self.stage = stage;
    }

    pub(super) fn unfinished(&self) -> bool {
        !matches!(self.stage, Stage::Completed | Stage::Cancelled)
    }

    fn status(&self, t: &Thread) -> Status {
        match self.stage {
            Stage::Completed => Status::Completed,
            Stage::Cancelled => Status::Cancelled,
            Stage::Interrupted => Status::Interrupted,
            Stage::Running if self.source == Source::Manual || !t.needs_attention(false) => {
                Status::Running
            }
            _ => Status::Waiting,
        }
    }

    fn view(&self, t: &Thread) -> ProjectTask {
        ProjectTask {
            task_id: self.id.clone(),
            parent_id: t.id(),
            child_id: t.id(),
            title: self.title.clone(),
            time: self.started.unwrap_or(self.created),
            created: Some(self.created),
            status: self.status(t),
            source: Some(self.source),
            stage: Some(self.stage),
            blockers: self.blockers.clone(),
            finished: self
                .started
                .filter(|_| {
                    matches!(
                        self.stage,
                        Stage::Completed | Stage::Cancelled | Stage::Interrupted | Stage::Review
                    )
                })
                .map(|_| self.updated),
            waited_ms: Some(self.waiting(now(), t.approval_ms())),
        }
    }
}

impl Thread {
    fn approval_ms(&self) -> u64 {
        self.profile.live_timing().map_or(0, |t| t.2)
    }
    fn item(&self, title: String, source: Source, plan: Option<String>, stage: Stage) -> Item {
        let at = now();
        Item {
            id: format!("{}:{}", self.meta.id, uuid()),
            title,
            source,
            plan,
            stage,
            created: at,
            started: matches!(stage, Stage::Running | Stage::Waiting).then_some(at),
            wait_baseline: self.approval_ms(),
            updated: at,
            waited: 0,
            run: if source == Source::Manual {
                None
            } else {
                self.active_task.clone()
            },
            blockers: vec![],
        }
    }

    pub(in crate::runtime) fn own_work(&self, id: &str) -> bool {
        self.meta
            .work
            .iter()
            .any(|i| i.id == id && i.run == self.active_task && i.source == Source::Agent)
    }

    pub(super) fn append_work<'a>(
        &'a self,
        tasks: &mut Vec<ProjectTask>,
        hidden: &mut std::collections::HashMap<&'a str, (&'a str, Status)>,
    ) {
        let archived = self.meta.fields["archived"] == true;
        for item in &self.meta.work {
            if archived && !item.unfinished() {
                hidden.insert(&item.id, (&item.title, item.status(self)));
            } else {
                tasks.push(item.view(self));
            }
        }
        if archived {
            return;
        }
        if self.has_active_task()
            || self.meta.work.iter().any(|i| {
                i.source != Source::Manual && matches!(i.stage, Stage::Running | Stage::Waiting)
            })
        {
            return;
        }
        if let Some((id, time, wait)) = self.profile.live_timing() {
            tasks.push(ProjectTask {
                task_id: format!("turn:{id}"),
                parent_id: self.id(),
                child_id: self.id(),
                title: self.profile.activity_label().map_or_else(
                    || "Unclassified work".into(),
                    |label| format!("Unclassified work · {label}"),
                ),
                time,
                created: None,
                source: Some(Source::Turn),
                stage: None,
                status: if self.needs_attention(false) {
                    Status::Waiting
                } else {
                    Status::Running
                },
                blockers: vec![],
                finished: None,
                waited_ms: Some(wait),
            });
        }
    }

    // The process may have been offline for hours. The last durable observation
    // is the only known cutoff for an interrupted turn.
    pub(super) fn recover_work(&mut self) {
        for item in &mut self.meta.work {
            if item.source != Source::Manual
                && matches!(item.stage, Stage::Pending | Stage::Running | Stage::Waiting)
            {
                item.stage = Stage::Interrupted;
                item.started = None;
            }
        }
    }

    pub(super) fn reconcile_work(&mut self, interrupted: bool) {
        let approval_ms = self.approval_ms();
        for item in &mut self.meta.work {
            if item.source != Source::Manual
                && matches!(item.stage, Stage::Pending | Stage::Running | Stage::Waiting)
            {
                item.transition(
                    if interrupted {
                        Stage::Interrupted
                    } else {
                        Stage::Review
                    },
                    approval_ms,
                );
                self.task_revision = Some(uuid());
            }
        }
    }

    pub(super) fn sync_plan(&mut self, key: String, entries: &[Value]) {
        // Replacement plans have no per-item IDs. Preserve only exact matches,
        // consuming duplicate labels once each. Never transfer a link to a new label.
        let approval_ms = self.approval_ms();
        let mut omitted = entries.len() > MAX_ITEMS;
        let mut matched = std::collections::HashSet::new();
        for entry in entries.iter().take(MAX_ITEMS) {
            let Some(title) = entry["content"].as_str().map(str::trim).filter(|s| {
                !s.is_empty() && s.chars().count() <= 160 && !s.chars().any(char::is_control)
            }) else {
                continue;
            };
            let stage = match entry["status"].as_str() {
                Some("pending") => Stage::Pending,
                Some("in_progress" | "inProgress") => Stage::Running,
                Some("completed") => Stage::Completed,
                Some("cancelled") => Stage::Cancelled,
                _ => Stage::Review,
            };
            if let Some(old) = self.meta.work.iter_mut().find(|i| {
                i.plan.as_ref() == Some(&key) && i.title == title && !matched.contains(&i.id)
            }) {
                old.transition(stage, approval_ms);
                matched.insert(old.id.clone());
            } else if self.meta.work.len() < MAX_ITEMS {
                let item = self.item(title.into(), Source::Plan, Some(key.clone()), stage);
                matched.insert(item.id.clone());
                self.meta.work.push(item);
            } else {
                omitted = true;
            }
        }
        for old in &mut self.meta.work {
            if old.plan.as_ref() == Some(&key) && !matched.contains(&old.id) {
                old.plan = None;
                if !matches!(old.stage, Stage::Completed | Stage::Cancelled) {
                    old.transition(Stage::Cancelled, approval_ms)
                }
            }
        }
        if omitted {
            self.notice("Project activity holds 256 items per thread. Check the full plan in the conversation.");
        }
        self.task_revision = Some(uuid());
    }

    pub(in crate::runtime) async fn edit_work(
        &mut self,
        store: &Store,
        edit: WorkEdit,
        agent: bool,
    ) -> Result<String> {
        if self.meta.fields["archived"] == true
            || self.composer.is_some()
            || self.meta.fields["sideChat"] == true
        {
            return Err("Choose an active, saved thread.".into());
        }
        let mut work = self.meta.work.clone();
        let valid_title = |title: &str| {
            !title.is_empty()
                && title.chars().count() <= 160
                && !title.chars().any(char::is_control)
        };
        let id = match edit {
            WorkEdit::Rename { task_id, title } => {
                let title = title.trim();
                if !valid_title(title) {
                    return Err("Use a task title of 1 to 160 characters.".into());
                }
                let item = work
                    .iter_mut()
                    .find(|i| !agent && i.id == task_id && i.source == Source::Manual)
                    .ok_or("Only manual tasks can be renamed.")?;
                item.title = title.into();
                task_id
            }
            WorkEdit::Delete { task_id } => {
                let index = work
                    .iter()
                    .position(|i| !agent && i.id == task_id && i.source == Source::Manual)
                    .ok_or("Only manual tasks can be deleted.")?;
                work.remove(index);
                task_id
            }
            WorkEdit::Create { title } => {
                let title = title.trim();
                if !valid_title(title) || work.len() >= MAX_ITEMS {
                    return Err(
                        "Use a short task title. Each thread holds up to 256 work items.".into(),
                    );
                }
                let item = self.item(
                    title.into(),
                    if agent { Source::Agent } else { Source::Manual },
                    None,
                    Stage::Pending,
                );
                let id = item.id.clone();
                work.push(item);
                id
            }
            WorkEdit::Update { task_id, status } => {
                let item = work
                    .iter_mut()
                    .find(|i| i.id == task_id)
                    .ok_or("Unknown task.")?;
                if (agent && !self.own_work(&task_id))
                    || (!agent
                        && item.source == Source::Agent
                        && !matches!(status, Stage::Completed | Stage::Cancelled))
                    || (item.source == Source::Plan
                        && (agent
                            || self.busy()
                            || !matches!(status, Stage::Completed | Stage::Cancelled)))
                    || matches!(status, Stage::Review | Stage::Interrupted)
                {
                    return Err("Cannot update this task.".into());
                }
                item.transition(status, self.approval_ms());
                task_id
            }
        };
        self.commit_work(store, work).await?;
        Ok(id)
    }

    pub(super) async fn commit_work(&mut self, store: &Store, work: Vec<Item>) -> Result<()> {
        let mut next = self.meta.clone();
        next.work = work;
        self.save_snapshot(store, super::json!(next), None, None, None, None)
            .await?;
        self.meta = next;
        self.task_revision = Some(uuid());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::json;
    use super::*;
    fn thread() -> Thread {
        Thread::new(
            json!({"id":"guide","provider":"claude","workspace":"project"}),
            vec![],
            Value::Null,
        )
        .unwrap()
    }

    #[test]
    fn replacement_preserves_exact_identities_and_never_moves_a_blocker() {
        let mut t = thread();
        let first = json!({"content":"Check","status":"pending"});
        let second = json!({"content":"Check","status":"completed"});
        let next = json!({"content":"Publish","status":"in_progress"});
        t.sync_plan("plan".into(), &[first.clone(), second.clone()]);
        let ids = t.meta.work.iter().map(|i| i.id.clone()).collect::<Vec<_>>();
        t.meta.work[0].blockers.push("other:1".into());
        t.sync_plan("plan".into(), &[next.clone(), first, second]);
        assert_eq!(t.meta.work.len(), 3);
        assert_eq!(t.meta.work[0].id, ids[0]);
        assert_eq!(t.meta.work[1].id, ids[1]);
        assert!(t.meta.work[2].blockers.is_empty());
        t.sync_plan("plan".into(), &[next]);
        assert_eq!(t.meta.work[0].stage, Stage::Cancelled);
        assert_eq!(t.meta.work[0].blockers, ["other:1"]);
        assert_eq!(t.meta.work[1].stage, Stage::Completed);
        t.sync_plan("plan".into(), &[]);
        assert_eq!(t.meta.work[2].stage, Stage::Cancelled);
    }

    #[test]
    fn timing_starts_on_execution_and_does_not_include_previous_approvals() {
        let t = thread();
        let mut item = t.item("Review".into(), Source::Agent, None, Stage::Pending);
        item.created = 1;
        assert_eq!(item.started, None);
        item.transition(Stage::Running, 800);
        assert!(item.started.unwrap() > 1);
        assert_eq!(item.waiting(now(), 950), 150);
        item.transition(Stage::Completed, 1000);
        assert_eq!(item.waited, 200);
        assert_eq!(item.waiting(now(), 3000), 200);
    }

    #[test]
    fn a_full_board_keeps_its_ids_and_reports_the_limit() {
        let mut t = thread();
        let entries = (0..MAX_ITEMS)
            .map(|i| json!({"content":format!("Check {i}"),"status":"pending"}))
            .collect::<Vec<_>>();
        t.sync_plan("plan".into(), &entries);
        let first = t.meta.work[0].id.clone();
        t.sync_plan(
            "plan".into(),
            &[json!({"content":"Latest","status":"pending"})],
        );
        assert_eq!(t.meta.work.len(), MAX_ITEMS);
        assert_eq!(t.meta.work[0].id, first);
        assert!(t.entries.iter().any(|e| {
            e.fields["text"]
                .as_str()
                .is_some_and(|text| text.contains("256 items"))
        }));
    }
}

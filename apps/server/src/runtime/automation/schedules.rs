//! The host owns timers. A saved occurrence is never submitted again after a restart.
use crate::runtime::{
    Arc, Data, DeleteSchedule, Duration, Hub, LabFeature, Result, SaveSchedule, Thread,
    agent_tools, json, now, uuid, workflows,
};
use jiff::{Timestamp, civil::Time, tz::TimeZone};
use tuki_protocol::{Prompt, ScheduleSpec, ScheduledTask, Timing};

// Starting all overdue work together can exhaust memory and account limits.
// Scheduled tasks and the agents of workflows share these places.
const CONCURRENT: usize = 4;

pub(in crate::runtime) fn pause_task(task: &mut ScheduledTask, reason: &str) {
    task.enabled = false;
    task.next_run_at = None;
    task.pause_reason = Some(reason.to_owned());
    task.edit_revision
        .get_or_insert_with(|| task.revision.clone());
    task.revision = uuid();
}

fn scheduler_period(fast: bool) -> Duration {
    if cfg!(debug_assertions) && fast {
        Duration::from_millis(100)
    } else {
        Duration::from_secs(1)
    }
}

pub(in crate::runtime) enum Change {
    Create(ScheduleSpec),
    Update(String, String, ScheduleSpec),
    Enable(String, String, bool),
    Run(String, String),
    Due(String, String),
    Acknowledge(String, String),
    Delete(String, String),
}

pub(in crate::runtime) fn next(timing: &Timing, after: u64) -> Result<u64> {
    match timing {
        Timing::Once { at } if *at > after && *at < 253402300800000 => Ok(*at),
        Timing::Once { .. } => Err("Choose a time in the future.".into()),
        Timing::Interval { minutes } if (1..=525600).contains(minutes) => {
            Ok(after + u64::from(*minutes) * 60_000)
        }
        Timing::Interval { .. } => Err("Choose an interval from one minute to one year.".into()),
        Timing::Weekly { time, days, zone } => {
            if days.is_empty()
                || days.len() > 7
                || days.iter().any(|d| *d > 6)
                || time.len() != 5
                || time.as_bytes()[2] != b':'
                || zone.len() > 80
            {
                return Err("Choose weekdays, a time and a time zone.".into());
            }
            let zone = TimeZone::get(zone)?;
            let time = time.parse::<Time>()?;
            let now =
                Timestamp::from_millisecond(after.try_into()?)?.to_zoned_datetime(zone.clone());
            let mut date = now.date();
            for _ in 0..=7 {
                if days.contains(&(date.weekday().to_sunday_zero_offset() as u8)) {
                    let due = zone.to_zoned_datetime(date.to_datetime(time))?;
                    if due > now {
                        return Ok(due.timestamp().as_millisecond().try_into()?);
                    }
                }
                date = date.tomorrow()?;
            }
            Err("Could not determine the next run.".into())
        }
    }
}

pub(in crate::runtime) fn after_due(timing: &Timing, due: u64, now: u64) -> Result<Option<u64>> {
    // Coalesce missed occurrences into one run and retain interval alignment.
    Ok(match timing {
        Timing::Once { .. } => None,
        Timing::Interval { minutes } => {
            let step = u64::from(*minutes) * 60_000;
            Some(due + ((now - due) / step + 1) * step)
        }
        _ => Some(next(timing, now)?),
    })
}

impl Thread {
    pub(in crate::runtime) fn take_scheduled_turn(&mut self) -> Option<(String, bool)> {
        let fields = self.meta.fields.as_object_mut()?;
        let run = fields.remove("scheduledTurn")?;
        let stop = fields
            .remove("stopWhenDone")
            .is_some_and(|value| value == true);
        Some((run.as_str()?.to_owned(), stop))
    }

    pub(in crate::runtime) fn busy_including_scheduled_work(&self) -> bool {
        self.busy()
            || self.scheduled_background
            || (self.release_after_run && self.schedule_active())
    }

    pub(in crate::runtime) fn schedule_active(&self) -> bool {
        let chat = &self.chat.fields;
        self.busy()
            || self.scheduled_background
            || !self.chat.permissions.is_empty()
            || chat["workState"]["state"] == "requires_action"
            || (self.release_after_run && self.unfinished_entries())
            || self.background_work()
    }

    // Cancellation grants are only a subset of ongoing work.
    pub(in crate::runtime) fn unfinished_entries(&self) -> bool {
        self.entries.iter().any(|entry| {
            let item = &entry.fields;
            match item["type"].as_str() {
                Some("subagent") => matches!(
                    item["state"].as_str(),
                    None | Some("Running" | "Needs attention")
                ),
                Some("work") => matches!(
                    item["status"].as_str(),
                    Some("pending" | "in_progress" | "running")
                ),
                _ => false,
            }
        })
    }
}

pub(in crate::runtime) fn valid_model(spec: &ScheduleSpec) -> bool {
    spec.model.as_ref().is_none_or(|id| {
        !id.trim().is_empty() && id.chars().count() <= 128 && !id.chars().any(char::is_control)
    })
}

impl Data {
    fn task_stop_reason(&self, task: &ScheduledTask, now: u64) -> Option<&'static str> {
        if task.spec.end_at.is_some_and(|end| end <= now) {
            return Some("End date reached.");
        }
        if task.spec.stop_when_done == Some(true)
            && let Some(run) = task.completion_run.as_deref()
            && task
                .last_thread_id
                .as_ref()
                .and_then(|id| self.threads.get(id))
                .is_some_and(|t| t.meta.fields["completedSchedule"] == run)
        {
            return Some("The agent finished the task.");
        }
        self.target_problem(&task.spec)
    }

    // Another run must not overwrite a completion before its pause is durable.
    fn can_schedule_in(&self, id: &str) -> bool {
        let Some(thread) = self.threads.get(id) else {
            return false;
        };
        thread.accepts_schedule()
            && thread.meta.fields["completedSchedule"]
                .as_str()
                .is_none_or(|run| {
                    !self
                        .schedules
                        .values()
                        .any(|task| task.enabled && task.completion_run.as_deref() == Some(run))
                })
    }

    fn previous_run_active(&self, task: &ScheduledTask) -> bool {
        task.last_thread_id
            .as_ref()
            .and_then(|id| self.threads.get(id))
            .is_some_and(Thread::schedule_active)
    }

    /// Agents that still use a place. One that waits for a person can wait all night,
    /// so it does not hold back the rest. Neither does a message someone sends
    /// after the run.
    fn working_automation(&self) -> usize {
        self.threads
            .values()
            .filter(|t| t.live.is_some())
            .filter(|t| {
                let schedule = t.meta.fields["scheduleId"].is_string();
                let workflow = t.meta.fields["workflowRunId"].is_string();
                t.scheduled_background
                    || t.meta.fields["scheduledTurn"].is_string()
                    || (schedule || workflow) && t.release_after_run
                    || schedule && t.meta.fields["scheduleStatus"] == "running"
                    || workflow && t.running_workflow()
            })
            .filter(|t| t.schedule_active() && !t.needs_attention(false))
            .count()
    }

    /// Scheduled tasks that could start now, in due order.
    fn ready_schedules(&self, now: u64) -> Vec<(u64, &ScheduledTask)> {
        if !self.lab_enabled(LabFeature::ScheduledTasks) {
            return vec![];
        }
        let mut due: Vec<_> = self
            .schedules
            .values()
            .filter(|s| s.enabled)
            .filter_map(|s| Some((s.next_run_at.filter(|at| *at <= now)?, s)))
            // A task that cannot start must not block the line behind it.
            .filter(|(_, s)| self.validate_schedule(&s.spec, None).is_ok())
            .filter(|(_, s)| !self.previous_run_active(s))
            .filter(|(_, s)| self.task_stop_reason(s, now).is_none())
            .filter(|(_, s)| {
                s.spec
                    .thread_id
                    .as_ref()
                    .is_none_or(|id| self.can_schedule_in(id))
            })
            .collect();
        due.sort_by_key(|(at, _)| *at);
        due
    }

    fn due_schedules(&self, now: u64) -> Vec<(String, String)> {
        let mut due = self.ready_schedules(now);
        if due.is_empty() {
            return vec![];
        }
        // A workflow step that has waited longer goes first, even if it needs more room.
        if let Some(first) = self.workflows.values().filter_map(workflows::queued).min() {
            due.retain(|(at, _)| *at <= first);
        }
        due.truncate(CONCURRENT.saturating_sub(self.working_automation()));
        due.into_iter()
            .map(|(_, s)| (s.id.clone(), s.revision.clone()))
            .collect()
    }

    /// Agents in one step start together. A step that needs more than all places
    /// starts once nothing else is working.
    pub(super) fn has_room(&self, id: &str, since: u64, agents: usize) -> bool {
        let working = self.working_automation();
        (working == 0 || working + agents <= CONCURRENT)
            && self
                .ready_schedules(now())
                .first()
                .is_none_or(|(at, _)| *at > since)
            && !self.workflows.values().any(|flow| {
                flow.id != id
                    && workflows::queued(flow).is_some_and(|at| (at, &*flow.id) < (since, id))
            })
    }

    fn target_problem(&self, spec: &ScheduleSpec) -> Option<&'static str> {
        let id = spec.thread_id.as_ref()?;
        let Some(t) = self.threads.get(id) else {
            return Some("The scheduled thread was deleted.");
        };
        if t.meta.fields["archived"] == true {
            return Some("The scheduled thread was archived.");
        }
        if t.meta.workspace != spec.root
            || t.meta.provider != spec.provider
            || t.meta.fields["sideChat"] == true
            || t.meta.fields["workflowRunId"].is_string()
            || t.meta.fields["scheduleId"].is_string()
            || t.meta.fields["newWorktree"] == true
            || t.meta.fields["worktreeProposal"].is_object()
            || t.meta.fields["pendingSession"].is_object()
            || t.meta.fields["setup"].is_object()
            || t.unsent_draft()
        {
            return Some("Choose an existing conversation with the same project and agent.");
        }
        None
    }

    fn validate_schedule(&self, spec: &ScheduleSpec, scope: Option<&str>) -> Result<()> {
        self.check_project(&spec.root)?;
        if let Some(reason) = self.target_problem(spec) {
            return Err(reason.into());
        }
        if spec.thread_id.is_some() && (scope.is_some() || spec.model.is_some()) {
            return Err(
                "A continuing task uses the conversation's current agent and model.".into(),
            );
        }
        if spec.max_runs == Some(0)
            || spec
                .end_at
                .is_some_and(|end| end <= now() || end >= 253402300800000)
        {
            return Err("Choose a positive run count or a future end date.".into());
        }
        if scope.is_some_and(|root| root != spec.root) {
            return Err("Choose the current project.".into());
        }
        if spec.name.trim().is_empty()
            || spec.name.chars().count() > 120
            || spec.prompt.trim().is_empty()
            || spec.prompt.len() > 32_000
        {
            return Err("Enter a task name up to 120 characters and a prompt up to 32 KB.".into());
        }
        if !valid_model(spec) {
            return Err("Choose a valid model.".into());
        }
        agent_tools::validate_provider(self, &spec.provider)
    }

    fn current_task(
        &self,
        id: &str,
        revision: &str,
        scope: Option<&str>,
        editing: bool,
    ) -> Result<ScheduledTask> {
        let task = self
            .schedules
            .get(id)
            .filter(|task| {
                scope.is_none_or(|root| task.spec.root == root && task.spec.thread_id.is_none())
            })
            .ok_or("This schedule no longer exists.")?;
        if task.revision != revision
            && !(editing && task.edit_revision.as_deref() == Some(revision))
        {
            return Err(
                "This schedule has changed. Review the current version and try again.".into(),
            );
        }
        Ok(task.clone())
    }
}

impl Hub {
    pub(in crate::runtime) async fn schedule(
        self: &Arc<Self>,
        session: Option<&agent_tools::Caller>,
        change: Change,
    ) -> Result<Option<ScheduledTask>> {
        let mut data = self.data.lock().await;
        if let Some(caller) = session {
            caller.check_launch(&data)?;
        }
        let root = session.map(|s| s.schedule_root(&data)).transpose()?;
        data.require_lab(LabFeature::ScheduledTasks)?;
        let scope = root.as_deref();
        let now = now();
        let mut run = None;
        let mut continuing = None;
        let due = matches!(change, Change::Due(..));
        let acknowledgement = matches!(change, Change::Acknowledge(..));
        let mut task = match change {
            Change::Create(spec) => {
                data.validate_schedule(&spec, scope)?;
                if data.saved_schedules().count() >= 200 {
                    return Err("Remove an old schedule before adding another.".into());
                }
                ScheduledTask {
                    completion_run: None,
                    run_count: None,
                    pause_reason: None,
                    created_by: session.map(|c| tuki_protocol::ScheduleCreator {
                        thread_id: c.id.clone(),
                        provider: spec.provider.clone(),
                        pending: true,
                    }),
                    id: uuid(),
                    revision: String::new(),
                    edit_revision: None,
                    next_run_at: Some(next(&spec.timing, now)?),
                    spec,
                    enabled: true,
                    last_run_at: None,
                    last_thread_id: None,
                }
            }
            Change::Update(id, revision, mut spec) => {
                let mut task = data.current_task(&id, &revision, scope, true)?;
                if session.is_some() {
                    spec.provider.clone_from(&task.spec.provider);
                    spec.model.clone_from(&task.spec.model);
                    spec.max_runs = task.spec.max_runs;
                    spec.end_at = task.spec.end_at;
                    spec.stop_when_done = task.spec.stop_when_done;
                }
                data.validate_schedule(&spec, scope)?;
                if task.spec.root != spec.root {
                    return Err("Create a new task to change projects.".into());
                }
                if task.spec.thread_id != spec.thread_id {
                    return Err("Create a new task to change conversations.".into());
                }
                if task.spec.max_runs != spec.max_runs {
                    task.run_count = None;
                }
                if task.spec.timing != spec.timing {
                    let due = next(&spec.timing, now)?;
                    task.next_run_at = task.enabled.then_some(due);
                }
                if spec.stop_when_done != Some(true) {
                    task.completion_run = None;
                }
                task.spec = spec;
                task
            }
            Change::Enable(id, revision, enabled) => {
                let mut task = data.current_task(&id, &revision, scope, false)?;
                if task.enabled == enabled {
                    return Ok(Some(task));
                }
                task.enabled = enabled;
                task.pause_reason = None;
                task.next_run_at = if enabled {
                    // Resuming future runs does not replace a turn still awaiting approval.
                    if !data.previous_run_active(&task) {
                        task.completion_run = None;
                    }
                    data.validate_schedule(&task.spec, scope)?;
                    Some(next(&task.spec.timing, now)?)
                } else {
                    None
                };
                task
            }
            Change::Acknowledge(id, revision) => {
                let mut task = data.current_task(&id, &revision, scope, false)?;
                task.created_by
                    .as_mut()
                    .ok_or("This task has no agent creator.")?
                    .pending = false;
                task.edit_revision
                    .get_or_insert_with(|| task.revision.clone());
                task
            }
            Change::Delete(id, revision) => {
                data.current_task(&id, &revision, scope, false)?;
                self.store.run(DeleteSchedule { id: id.clone() }).await?;
                data.schedules.remove(&id);
                self.notify();
                return Ok(None);
            }
            Change::Run(id, revision) | Change::Due(id, revision) => {
                let mut task = data.current_task(&id, &revision, scope, false)?;
                if let Some(reason) = data.task_stop_reason(&task, now) {
                    return Err(reason.into());
                }
                data.validate_schedule(&task.spec, scope)?;
                if task
                    .spec
                    .max_runs
                    .is_some_and(|limit| task.run_count.unwrap_or(0) >= limit)
                {
                    return Err("The run limit was reached. Edit the task first.".into());
                }
                if data.previous_run_active(&task) {
                    return Err("The previous run is still active.".into());
                }
                let spec = &task.spec;
                if let Some(target) = &spec.thread_id {
                    if !data.can_schedule_in(target) {
                        return Err("Waiting for the conversation and its queue.".into());
                    }
                    let t = data.thread(target)?;
                    if t.live.is_none() {
                        t.connect(self)?;
                        self.notify();
                        if due {
                            return Ok(None);
                        }
                        return Err("Connecting to the conversation. Run again when ready.".into());
                    }
                    continuing = Some(target.clone());
                    task.last_thread_id = Some(target.clone());
                } else {
                    let mut thread = data.new_thread(
                        spec.root.clone(),
                        Some(spec.provider.clone()),
                        json!({
                            "title": spec.name, "customTitle": true, "unread": true,
                            "scheduleId": task.id, "scheduleStatus": "running", "scheduleStartedAt": now
                        }),
                    )?;
                    let run_id = thread.id();
                    thread.outbox_mut().queue.push_back(
                        crate::runtime::conversations::QueuedPrompt {
                            queued_at: Some(crate::runtime::now()),
                            next_model: spec.model.as_ref().map(|id| tuki_protocol::NextModel {
                                model: id.clone(),
                                effort: None,
                            }),
                            revision: None,
                            id: run_id,
                            prompt: Prompt {
                                text: spec.prompt.clone(),
                                images: vec![],
                                ..Default::default()
                            },
                        },
                    );
                    task.last_thread_id = Some(thread.id());
                    run = Some(thread);
                }
                task.last_run_at = Some(now);
                if let Some(due) = task.next_run_at
                    && due <= now
                {
                    task.next_run_at = after_due(&spec.timing, due, now)?;
                    task.enabled = task.next_run_at.is_some();
                }
                if let Some(limit) = spec.max_runs {
                    let count = task.run_count.unwrap_or(0) + 1;
                    task.run_count = Some(count);
                    if count >= limit {
                        task.enabled = false;
                        task.next_run_at = None;
                        task.pause_reason = Some("Run limit reached.".into());
                    }
                }
                task
            }
        };
        // A repeated run, delete or pause still requires the exact latest revision.
        if run.is_some() || continuing.is_some() {
            task.edit_revision
                .get_or_insert_with(|| task.revision.clone());
        } else if !acknowledgement {
            if session.is_none()
                && let Some(creator) = &mut task.created_by
            {
                creator.pending = false;
            }
            task.edit_revision = None;
        }
        task.revision = uuid();
        if run.is_some() || continuing.is_some() {
            task.completion_run =
                (task.spec.stop_when_done == Some(true)).then(|| task.revision.clone());
        }
        if task.enabled
            && task
                .spec
                .max_runs
                .is_some_and(|limit| task.run_count.unwrap_or(0) >= limit)
        {
            return Err("Edit the run limit before resuming.".into());
        }
        if let Some(target) = continuing {
            data.thread(&target)?
                .scheduled_turn(&self.store, &task)
                .await?;
        } else {
            if let Some(t) = run.as_mut() {
                t.meta.fields["scheduledTurn"] = json!(task.revision);
                if task.spec.stop_when_done == Some(true) {
                    t.meta.fields["stopWhenDone"] = json!(true);
                }
            }
            self.store
                .run(SaveSchedule {
                    task: json!(task),
                    run: run.as_ref().map(|t| (json!(t.meta), t.saved_queue())),
                })
                .await?;
        }
        data.schedules.insert(task.id.clone(), task.clone());
        if let Some(mut thread) = run {
            if let Err(error) = thread.connect(self) {
                thread.disconnect();
                thread.notice(&error.to_string());
                thread.save(&self.store).await?;
            }
            data.threads.insert(thread.id(), thread);
        }
        self.notify();
        Ok(Some(task))
    }

    pub(in crate::runtime) fn start_scheduler(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        let mut shutdown = self.app.shutdown.clone();
        let report_passes = cfg!(debug_assertions)
            && std::env::var("TUKI_TEST_SCHEDULER_PASSES").as_deref() == Ok("1");
        let period = scheduler_period(report_passes);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown.wait_for(|stop| *stop) => break,
                    _ = tokio::time::sleep(period) => {}
                }
                let Some(hub) = weak.upgrade() else { break };
                let started = report_passes.then(now);
                hub.advance_workflows().await;
                let due = {
                    let mut data = hub.data.lock().await;
                    let now = now();
                    hub.resume_due_quotas(&mut data, now).await;
                    if data.wake_projects(&hub.store, now).await.unwrap_or(false) {
                        hub.notify();
                    }
                    if data.wake_threads(&hub.store, now).await.unwrap_or(false) {
                        hub.notify();
                    }
                    let stopped: Vec<_> = data
                        .schedules
                        .values()
                        .filter(|task| task.enabled)
                        .filter_map(|task| {
                            let reason = data.task_stop_reason(task, now)?;
                            let mut task = task.clone();
                            pause_task(&mut task, reason);
                            Some(task)
                        })
                        .collect();
                    for task in stopped {
                        if hub
                            .store
                            .run(SaveSchedule {
                                task: json!(task),
                                run: None,
                            })
                            .await
                            .is_ok()
                        {
                            data.schedules.insert(task.id.clone(), task);
                            hub.notify();
                        }
                    }
                    data.due_schedules(now)
                };
                for (id, revision) in due {
                    if *shutdown.borrow() {
                        return;
                    }
                    if let Err(error) = hub.schedule(None, Change::Due(id, revision)).await {
                        tracing::warn!(%error,"could not start scheduled task");
                    }
                }
                if let Some(started) = started {
                    eprintln!("scheduler pass completed {started}");
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scheduler_keeps_its_normal_delay_without_debug_opt_in() {
        assert_eq!(scheduler_period(false), Duration::from_secs(1));
        if !cfg!(debug_assertions) {
            assert_eq!(scheduler_period(true), Duration::from_secs(1));
        }
    }

    #[test]
    fn weekdays_stay_at_local_time_across_clock_changes() -> Result<()> {
        let stamp = |s: &str| s.parse::<Timestamp>().unwrap().as_millisecond() as u64;
        let timing = Timing::Weekly {
            time: "09:00".into(),
            zone: "America/New_York".into(),
            days: vec![1, 5],
        };
        let friday = stamp("2026-03-06T14:00:00Z");
        assert_eq!(next(&timing, friday - 1)?, friday);
        assert_eq!(next(&timing, friday)?, stamp("2026-03-09T13:00:00Z"));
        assert!(next(&Timing::Once { at: friday }, friday).is_err());
        Ok(())
    }
}

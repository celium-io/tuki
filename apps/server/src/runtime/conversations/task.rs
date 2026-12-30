//! A delegated prompt has a unique ID independent of the child session or its
//! position in the queue. Only the live run can be stopped. The final answer
//! carries its own receipt so a later turn or a rewind cannot replace it.
use super::{
    Deserialize, Entry, PendingRequest, Prompt, PromptImage, QueuedPrompt, Result, Serialize,
    Store, Thread, ThreadStatus, Value, json, mpsc, uuid,
};
use crate::runtime::delegation::{Contract, Task, TaskParent};
use tuki_protocol::{DelegatedTaskStatus as Status, DelegatedTaskSummary};

mod graph;
#[cfg(test)]
mod tests;

#[derive(Serialize, Deserialize)]
pub(super) struct Run {
    id: String,
    owner: String,
    state: State,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    launch_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    finished: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    waited_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    blockers: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    contract: Option<Contract>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::runtime) enum State {
    Pending,
    Completed,
    Structured(Value),
    Interrupted(String),
    Cancelled,
    Failed(String),
    Uncertain(String),
}

impl Entry {
    pub(in crate::runtime) fn completed_result(&self, owner: &str) -> Option<&str> {
        let run = self.task.as_ref()?;
        (run.owner == owner && matches!(run.state, State::Completed | State::Structured(_)))
            .then_some(run.id.as_str())
    }
}

impl Thread {
    pub(in crate::runtime) fn accepts_delegation(&self) -> bool {
        self.outbox.pending.is_none()
            && !self.recovering_prompt()
            && !self.direct_model_pending()
            // Only the viewer can initiate sharing history with the new agent.
            && !self.pending_handoff()
            && self.chat.pending_mode.is_none()
            && !self
                .chat
                .workspace_tools
                .as_ref()
                .or(self.chat.pending_workspace_tools.as_ref())
                .is_some_and(|a| a.enabled)
            && self.chat.fields["browserAccess"] != true
            && self.chat.permissions.is_empty()
            && self.chat.options.iter().all(|o| {
                o.id != "mode" || matches!(o.value.as_str(), "default" | "read-only" | "plan")
            })
    }

    pub(in crate::runtime) fn check_task_idle(&self) -> Result<()> {
        if self.active_task.is_some()
            || self.outbox.pending.is_some()
            || self.direct_model_pending()
            || self.recovering_prompt()
            || !self.outbox.queue.is_empty()
            || self.chat.paused
            || !matches!(self.chat.status, ThreadStatus::Idle | ThreadStatus::Ready)
        {
            return Err("Wait for the target thread to be idle with an empty queue.".into());
        }
        Ok(())
    }

    pub(in crate::runtime) fn prepare_task(
        &mut self,
        owner: &str,
        task: Task,
        images: Vec<PromptImage>,
    ) -> Result<String> {
        self.check_task_idle()?;
        if let Some(contract) = &task.contract {
            contract.check()?;
        }
        let id = format!("{}:{}", self.meta.id, uuid());
        let marker = self.entries.len();
        if owner.starts_with("linked:") {
            self.add(
                json!({"type":"notice","text":"Task from a linked computer","linkedTask":true}),
            );
        } else if self.meta.fields["workflowRunId"] == owner {
            self.notice("Workflow task");
        } else {
            self.add(json!({"type":"notice","text":"Delegated task","taskParent":owner}));
        }
        self.entries[marker].task = Some(Run {
            id: id.clone(),
            owner: owner.to_owned(),
            state: State::Pending,
            launch_title: self.meta.fields["title"].as_str().map(str::to_owned),
            started: Some(crate::runtime::now()),
            finished: None,
            waited_ms: None,
            blockers: Vec::new(),
            model: None,
            contract: task.contract,
        });
        self.outbox_mut().queue.push_back(QueuedPrompt {
            queued_at: Some(crate::runtime::now()),
            next_model: task.model.map(|model| tuki_protocol::NextModel {
                model,
                effort: None,
            }),
            revision: None,
            id: id.clone(),
            prompt: Prompt {
                text: task.message,
                images,
                ..Default::default()
            },
        });
        self.active_task = Some(id.clone());
        Ok(id)
    }

    pub(in crate::runtime) async fn stage_task(
        &mut self,
        store: &Store,
        owner: &str,
        task: Task,
        images: Vec<PromptImage>,
        parent: Option<TaskParent<'_>>,
    ) -> Result<String> {
        let checkout = parent.as_ref().and_then(|p| p.checkout_project);
        self.stage_checkout_task(
            store,
            owner,
            task,
            images,
            parent.map(|p| p.thread),
            checkout,
        )
        .await
    }

    pub(in crate::runtime) async fn stage_checkout_task(
        &mut self,
        store: &Store,
        owner: &str,
        mut task: Task,
        images: Vec<PromptImage>,
        parent: Option<&mut Thread>,
        checkout_project: Option<&str>,
    ) -> Result<String> {
        let marker = self.entries.len();
        let group_id = task.group_id.take();
        let id = self.prepare_task(owner, task, images)?;
        // The link, attribution and prompt are one transaction. No agent has
        // started yet and the viewer's draft and attachments remain untouched.
        let link = parent.as_ref().map(|p| {
            p.next_entry(json!({
                "type":"delegation","taskId":id,"groupId":group_id,"childId":self.meta.id, "title":self.meta.fields["title"]
            }))
        });
        if let Err(error) = self
            .save_with_link(store, link.as_ref(), checkout_project)
            .await
        {
            self.active_task = None;
            self.dirty.retain(|i| *i != marker);
            self.entries.pop();
            self.outbox_mut().queue.pop_back();
            return Err(error);
        }
        self.has_receipts = true;
        self.task_revision = Some(uuid());
        if let (Some(parent), Some(mut link)) = (parent, link) {
            parent.transcript_revision += 1;
            parent.changed_from = parent.entries.len();
            link.revision = parent.transcript_revision;
            parent.entries.push(link);
        }
        Ok(id)
    }

    pub(in crate::runtime) fn cancel_task(&mut self, owner: &str, id: &str) -> Result<()> {
        if !self.running_for(owner)
            || !self.owns_active_task(id)
            || self.chat.status == ThreadStatus::Stopping
        {
            return Err("The requested task is no longer cancellable.".into());
        }
        self.stop()
    }

    pub(super) fn expire_tasks(&mut self) {
        // Never replay an agent's prompt or restore cancellation authority on
        // restart. A user's unrelated queued messages stay paused.
        for (i, entry) in self.entries.iter_mut().enumerate() {
            if let Some(run) = &mut entry.task
                && matches!(run.state, State::Pending)
            {
                let message = self
                    .outbox
                    .queue
                    .iter()
                    .find(|p| p.id == run.id)
                    .map(|p| p.prompt.text.clone())
                    .unwrap_or_default();
                run.state = State::Interrupted(message);
                self.meta.fields["unread"] = json!(true);
                self.outbox.queue.retain(|p| p.id != run.id);
                self.dirty.push(i);
            }
        }
        self.chat.paused = !self.outbox.queue.is_empty();
    }

    pub(super) fn active_marker(&self) -> Option<usize> {
        let id = self.active_task.as_ref()?;
        self.entries
            .iter()
            .rposition(|e| e.task.as_ref().is_some_and(|run| run.id == *id))
    }

    pub(super) fn record_task_model(&mut self, model: &str) {
        if let Some(index) = self.active_marker()
            && let Some(run) = &mut self.entries[index].task
        {
            run.model = Some(model.to_owned());
            self.dirty.push(index);
        }
    }

    pub(in crate::runtime) fn owns_active_task(&self, id: &str) -> bool {
        self.active_task.as_deref() == Some(id)
    }

    pub(in crate::runtime) fn has_active_task(&self) -> bool {
        self.active_task.is_some()
    }

    pub(in crate::runtime) fn has_task_from(&self, owner: &str) -> bool {
        self.entries
            .iter()
            .any(|e| e.task.as_ref().is_some_and(|run| run.owner == owner))
    }

    pub(super) fn active_task_owner(&self) -> Option<&str> {
        self.active_marker()
            .and_then(|i| self.entries[i].task.as_ref())
            .map(|run| run.owner.as_str())
    }

    pub(in crate::runtime) fn running_for(&self, owner: &str) -> bool {
        self.active_task_owner() == Some(owner)
    }

    pub(super) fn finish_turn_task(&mut self, reason: &str) {
        self.finish_task(if reason == "end_turn" {
            Ok(())
        } else {
            Err(reason)
        });
    }

    pub(in crate::runtime) fn finish_task(&mut self, outcome: std::result::Result<(), &str>) {
        self.settle_task(outcome.map_err(|reason| match reason {
            "cancelled" | "canceled" => State::Cancelled,
            error => State::Failed(error.chars().take(1024).collect()),
        }));
    }

    pub(super) fn interrupt_task(&mut self, message: &str) {
        self.settle_task(Err(State::Uncertain(message.chars().take(1024).collect())));
    }

    fn settle_task(&mut self, outcome: std::result::Result<(), State>) {
        let marker = self.active_marker();
        self.active_task = None;
        self.workflow_turn_end = None;
        let Some(index) = marker else {
            return;
        };
        let Some(mut run) = self.entries.get_mut(index).and_then(|e| e.task.take()) else {
            return;
        };
        self.dirty.push(index);
        if self.outbox.queue.front().is_some_and(|p| p.id == run.id) {
            self.outbox_mut().queue.pop_front();
        }
        let mut receipt = index;
        run.state = match outcome {
            _ if self.chat.status == ThreadStatus::Stopping => State::Cancelled,
            Err(state) => state,
            Ok(()) => {
                // Only an answer from this turn belongs to the task. In
                // particular, an empty turn must not inherit an old reply.
                if let Some(i) = self
                    .entries
                    .iter()
                    .enumerate()
                    .skip(index + 1)
                    .rev()
                    .find_map(|(i, e)| {
                        (e.fields["type"] == "agent"
                            && e.fields["text"].as_str().is_some_and(|s| !s.is_empty()))
                        .then_some(i)
                    })
                {
                    receipt = i;
                    self.dirty.push(i);
                    if let Some(contract) = &run.contract {
                        let text = self.entries[i].fields["text"].as_str().unwrap_or_default();
                        match contract.parse(text) {
                            Some(output) => State::Structured(output),
                            None => State::Failed("The final answer did not satisfy outputSchema or exceeded 32000 bytes.".into()),
                        }
                    } else {
                        State::Completed
                    }
                } else {
                    State::Failed("Agent returned no text for this task.".into())
                }
            }
        };
        if matches!(
            run.state,
            State::Failed(_) | State::Uncertain(_) | State::Interrupted(_)
        ) {
            self.meta.fields["unread"] = json!(true);
        }
        run.finished = Some(crate::runtime::now());
        run.waited_ms = self.profile.task_timing().map(|(_, _, wait)| wait);
        self.entries[receipt].task = Some(run);
        self.task_revision = Some(uuid());
    }

    pub(super) fn active_contract(&self) -> Option<&Contract> {
        self.entries[self.active_marker()?]
            .task
            .as_ref()?
            .contract
            .as_ref()
    }

    pub(in crate::runtime) fn delegated_question(&self, id: &str) -> Option<&PendingRequest> {
        if !self.owns_active_task(id)
            || self.chat.status != ThreadStatus::Working
            || self.live.as_ref().is_none_or(mpsc::Sender::is_closed)
        {
            return None;
        }
        self.chat.permissions.iter().find(|p| {
            p.owner.is_none()
                && p.fields["type"] == "question"
                && p.fields["sessionForm"] == true
                && p.fields["url"].is_null()
                && p.fields["schema"].is_string()
        })
    }

    pub(in crate::runtime) fn interrupted_task(
        &self,
    ) -> Option<(&str, &str, &str, Option<&Contract>)> {
        // Only reopening a saved task can produce State::Interrupted.
        if !self.has_receipts {
            return None;
        }
        let (index, run) = self.entries.iter().enumerate().rev().find_map(|(i, e)| {
            #[cfg(test)]
            RECEIPT_ROWS.set(RECEIPT_ROWS.get() + 1);
            Some((i, e.task.as_ref()?))
        })?;
        let State::Interrupted(saved) = &run.state else {
            return None;
        };
        let mut message = saved.as_str();
        for entry in &self.entries[index + 1..] {
            match entry.fields["type"].as_str() {
                Some("user") if entry.fields["taskId"] == run.id => {
                    message = entry.fields["text"].as_str()?
                }
                Some("user" | "handoff") => return None,
                _ => {}
            }
        }
        Some((&run.id, &run.owner, message, run.contract.as_ref()))
    }

    fn find_task(
        &self,
        owner: &str,
        id: &str,
        hint: Option<usize>,
    ) -> Option<(usize, &Entry, &Run)> {
        // Completion can move a receipt to the final reply. A rewind can
        // also reuse its position, so always recheck both IDs.
        hint.into_iter()
            .chain((0..self.entries.len()).rev())
            .find_map(|index| {
                let entry = self.entries.get(index)?;
                let run = entry.task.as_ref()?;
                (run.owner == owner && run.id == id).then_some((index, entry, run))
            })
    }

    pub(in crate::runtime) fn task_receipt(
        &self,
        owner: &str,
        id: &str,
    ) -> Result<(&Entry, &State)> {
        self.find_task(owner, id, None)
            .map(|(_, entry, run)| (entry, &run.state))
            .ok_or_else(|| "Unknown task.".into())
    }

    pub(in crate::runtime) fn describe_task(
        &self,
        owner: &str,
        summary: &mut DelegatedTaskSummary,
        hint: &mut Option<usize>,
    ) {
        let id = &summary.task_id;
        let Some((index, entry, run)) = self.find_task(owner, id, *hint) else {
            return;
        };
        *hint = Some(index);
        summary.model.clone_from(&run.model);
        // Only the currently executing task can borrow the live session's model.
        // A later turn changing its settings cannot relabel a historical result.
        if summary.model.is_none()
            && self.owns_active_task(id)
            && self.chat.status == ThreadStatus::Working
        {
            summary.model = self
                .chat
                .options
                .iter()
                .find(|option| option.id == "model" && !option.value.is_empty())
                .map(|option| option.value.clone());
        }
        let (status, preview) = self.task_display(entry, run);
        summary.status = status;
        summary.preview = preview.map(|text| {
            let end = text.floor_char_boundary(160);
            if end < text.len() {
                format!("{}…", &text[..end])
            } else {
                text.to_owned()
            }
        });
    }

    fn task_display<'a>(&'a self, entry: &'a Entry, run: &'a Run) -> (Status, Option<&'a str>) {
        let id = &run.id;
        match &run.state {
            State::Completed | State::Structured(_) => {
                (Status::Completed, entry.fields["text"].as_str())
            }
            State::Cancelled => (Status::Cancelled, None),
            State::Interrupted(_) => (Status::Interrupted, None),
            State::Failed(reason) | State::Uncertain(reason) => {
                (Status::Failed, Some(reason.as_str()))
            }
            State::Pending if !self.owns_active_task(id) => (Status::Interrupted, None),
            State::Pending if self.needs_attention(false) => (
                Status::Waiting,
                self.delegated_question(id)
                    .and_then(|q| q.fields["message"].as_str()),
            ),
            State::Pending => (
                match self.chat.status {
                    ThreadStatus::Starting => Status::Starting,
                    ThreadStatus::Stopping => Status::Stopping,
                    _ => Status::Running,
                },
                None,
            ),
        }
    }

    pub(in crate::runtime) fn task_status(&self, owner: &str, id: &str) -> Result<Value> {
        let (entry, state) = self.task_receipt(owner, id)?;
        let mut response = json!({"taskId":id,"threadId":self.meta.id});
        if let Some(model) = entry.task.as_ref().and_then(|run| run.model.as_ref()) {
            response["model"] = json!(model);
        }
        let status = match state {
            State::Interrupted(_) => {
                response["interrupted"] = json!(true);
                response["error"] = json!(
                    "The server stopped during this task. Review continuation in the child conversation."
                );
                "failed"
            }
            State::Structured(output) => {
                response["output"] = output.clone();
                "completed"
            }
            State::Pending => match self.chat.status {
                ThreadStatus::Starting => "starting",
                ThreadStatus::Stopping => "stopping",
                _ => {
                    if let Some(q) = self.delegated_question(id) {
                        response["question"] = json!({"requestId":q.request_id,"message":q.fields["message"],
                            "schema":serde_json::from_str::<Value>(q.fields["schema"].as_str().unwrap_or_default())?});
                    }
                    "running"
                }
            },
            State::Completed => {
                let text = entry.fields["text"]
                    .as_str()
                    .ok_or("Missing task result.")?;
                let end = text.floor_char_boundary(32_000);
                response["result"] = json!(&text[..end]);
                response["truncated"] = json!(end < text.len());
                "completed"
            }
            State::Failed(error) | State::Uncertain(error) => {
                response["error"] = json!(error);
                "failed"
            }
            State::Cancelled => "cancelled",
        };
        response["status"] = json!(status);
        Ok(response)
    }
}

#[cfg(test)]
thread_local!(pub(in crate::runtime) static RECEIPT_ROWS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) });

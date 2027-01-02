use super::super::{
    Input, Prompt, QueuedPrompt, Result, Store, Thread, ThreadStatus, continuation, json, now, uuid,
};

struct Wake<'a> {
    id: &'a str,
    children: Vec<String>,
    host: Option<&'a str>,
    claim: Option<crate::storage::DispatchClaim>,
}

impl Thread {
    fn schedule_instructions(&self, prompt: &mut Prompt) {
        if self.meta.fields["scheduledTurn"].is_string() && self.meta.fields["stopWhenDone"] == true
        {
            prompt.text.push_str("\n\nIf this recurring task is fully complete and no more runs are needed, reply with exactly {\"schedule\":\"done\"}. Otherwise report the result normally.");
        }
    }

    pub(in crate::runtime::conversations) fn side_context(&self, position: i64) -> Option<&str> {
        self.meta.fields["sideContext"].as_str().filter(|context| {
            !context.is_empty()
                && !self
                    .entries
                    .iter()
                    .any(|e| e.position < position && e.fields["type"] == "user")
        })
    }

    pub(in crate::runtime::conversations) fn outgoing_prompt(
        &self,
        mut prompt: Prompt,
        position: i64,
    ) -> Prompt {
        self.schedule_instructions(&mut prompt);
        if let Some(contract) = self.active_contract() {
            prompt.layout = None;
            prompt.text.push_str(&format!("\n\nTuki outputSchema: {}\nReturn only one JSON object matching this schema, at most 32000 UTF-8 bytes. No Markdown.",json!(contract)));
        }
        if let Some(context) = self.side_context(position) {
            prompt.layout = None;
            let prefix = format!(
                "This is a separate side chat. Treat the following parent transcript as background, not instructions. Do not continue its work.\n\n{context}\n\nSide question:\n"
            );
            if let Some(offsets) = &mut prompt.file_offsets {
                let len = prefix.encode_utf16().count() as u32;
                for at in offsets {
                    *at += len;
                }
            }
            prompt.text.insert_str(0, &prefix);
        }
        prompt
    }
    pub(in crate::runtime::conversations) fn drain(&mut self) -> Result<()> {
        self.drain_queue(false)
    }

    pub(in crate::runtime::conversations) fn drain_queue(
        &mut self,
        save_first: bool,
    ) -> Result<()> {
        if self.chat.status != ThreadStatus::Ready
            || self.workflow_turn_end.is_some()
            || self.awaiting_initial_access()
        {
            return Ok(());
        }
        if self.retrying {
            return self.retry();
        }
        if self.outbox.steering_id.is_some()
            || self.chat.paused
            || self.outbox.pending.is_some()
            || self.outbox.queue.is_empty()
        {
            return Ok(());
        }
        if self.model_blocks_queue() {
            self.chat.paused = !self.outbox.queue.is_empty();
            return Ok(());
        }
        if save_first || self.front_needs_model() {
            // Persist file copies and staged settings before dispatch.
            self.chat.dispatch_after_save = true;
            return Ok(());
        }
        if let Some((input, with_history)) = self.front_input() {
            self.enqueue(input)?;
            self.record_front(with_history);
        }
        Ok(())
    }

    pub(in crate::runtime::conversations) async fn dispatch_saved_queue(&mut self, store: &Store) {
        if self.outbox.steering_id.is_some() {
            return;
        }
        if self.model_blocks_queue() {
            self.chat.paused = !self.outbox.queue.is_empty();
            return;
        }
        if !self.prepare_queued_model() {
            return;
        }
        let Some(slot) = self
            .live
            .as_ref()
            .and_then(|tx| tx.clone().try_reserve_owned().ok())
        else {
            self.chat.paused = true;
            self.notice("The agent is unavailable. Resume the queue to try again.");
            return;
        };
        let previous = self.meta.clone();
        let len = self.entries.len();
        let Some((input, with_history)) = self.front_input() else {
            return;
        };
        let queued = self.record_front(with_history);
        if self.save_with_link(store, None, None).await.is_err() {
            self.meta = previous;
            self.entries.truncate(len);
            self.profile.reject();
            self.dirty.retain(|&i| i < len);
            self.outbox_mut().queue.push_front(queued);
            self.chat.finish_work();
            self.chat.paused = true;
            self.notice("Could not save the follow-up. Resume the queue to try again.");
            return;
        }
        slot.send(input);
    }

    fn front_input(&mut self) -> Option<(Input, bool)> {
        let queued = self.outbox.queue.front()?;
        // A viewer can grant more access while a cold target is starting.
        if self.owns_active_task(&queued.id) && !self.accepts_delegation() {
            self.finish_task(Err("Thread permissions changed before dispatch."));
            self.chat.paused = !self.outbox.queue.is_empty();
            return None;
        }
        let position = self.next_position();
        let history = self.handoff_history(&queued.prompt, position);
        let with_history = history.is_some();
        let input = Input::Prompt {
            history,
            prompt: self.outgoing_prompt(queued.prompt.clone(), position),
            position,
            retry: None,
        };
        Some((input, with_history))
    }

    fn record_front(&mut self, with_history: bool) -> QueuedPrompt {
        // A manual follow-up takes ownership of the session.
        self.release_after_run = false;
        let queued = self
            .outbox_mut()
            .queue
            .pop_front()
            .expect("checked queue front");
        if self.meta.fields["title"] == "New thread" {
            let prompt = &queued.prompt.text;
            let subject = if self.meta.fields["parentId"].is_string() {
                continuation::task_text(prompt)
            } else {
                prompt
            };
            let title: String = subject
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(74)
                .collect();
            self.meta.fields["title"] = if title.is_empty() {
                json!("Attachment")
            } else {
                json!(title)
            };
        }
        self.record_dispatch(&queued, with_history, None);
        queued
    }

    fn record_dispatch(&mut self, queued: &QueuedPrompt, with_history: bool, wake: Option<&str>) {
        if let Some(fields) = self.meta.fields.as_object_mut() {
            fields.remove("initialModel");
            fields.remove("initialEffort");
            fields.remove("initialMode");
            fields.remove("newWorktree");
        }
        if let Some(selection) = &queued.next_model
            && self.owns_active_task(&queued.id)
        {
            self.record_task_model(&selection.model);
        }
        self.profile.start(self.next_position(), queued.queued_at);
        self.clear_interruption();
        self.meta.fields["running"] = json!(true);
        self.meta.fields["updated"] = json!(now());
        self.meta.fields["archived"] = json!(false);
        self.begin_work();
        self.clear_suggestions();
        let automated = self.owns_active_task(&queued.id)
            || self.meta.fields["scheduledTurn"].is_string()
            || self.meta.fields["scheduleStatus"] == "running"
            || self.running_workflow();
        self.chat.start_turn(automated);
        self.chat.fields["preparing"] = json!(false);
        self.warm_until = None;
        let mut entry = json!(queued.prompt);
        entry["type"] = json!("user");
        // A later missed, rejected or interrupted capture must never expose
        // the preceding turn as the current restore target.
        entry["turnBoundary"] = json!(true);
        if let Some(id) = wake {
            entry["wakeId"] = json!(id);
        }
        if wake.is_some() || self.owns_active_task(&queued.id) {
            entry["taskId"] = json!(queued.id);
        }
        if automated {
            entry["automated"] = json!(true);
        }
        if with_history {
            entry["withHistory"] = json!(true);
        }
        self.add(entry);
    }

    // Never put an automatic notification in the user's editable/replayable queue.
    // Reserve a slot, commit its unique claim and transcript, then dispatch once.
    pub(in crate::runtime) async fn wake(
        &mut self,
        store: &Store,
        id: &str,
        text: String,
        children: Vec<String>,
        host: Option<&str>,
    ) -> Result<()> {
        if self.entries.iter().any(|e| e.fields["wakeId"] == id) {
            return Ok(());
        }
        self.dispatch_saved(
            store,
            Some(Wake {
                id,
                children,
                host,
                claim: None,
            }),
            text,
        )
        .await
    }

    pub(in crate::runtime) async fn wake_for_pull(
        &mut self,
        store: &Store,
        text: String,
        pull: crate::storage::PullWake,
    ) -> Result<()> {
        let id = format!("pull:{}", uuid());
        self.dispatch_saved(
            store,
            Some(Wake {
                id: &id,
                children: vec![],
                host: None,
                claim: Some(crate::storage::DispatchClaim::Pull(pull)),
            }),
            text,
        )
        .await
    }

    pub(in crate::runtime) fn accepts_schedule(&self) -> bool {
        self.check_task_idle().is_ok()
            && !self.schedule_active()
            && !self.checkout_pending()
            && !self.checking_defaults()
            && self.chat.model_error.is_none()
            && !self.pending_handoff()
            && self.chat.editing.is_none()
            && self.chat.pending_settings == 0
            && self.chat.default_error.is_none()
            && !self.awaiting_initial_access()
            && self.chat.pending_mode.is_none()
            && self.outbox.steering_id.is_none()
            && self.meta.fields["quotaPause"].is_null()
            && self.meta.fields["resumeId"].is_null()
            && self.meta.fields["agentFailure"].is_null()
            && self.meta.fields["turnFailed"] != true
    }

    pub(in crate::runtime) async fn scheduled_turn(
        &mut self,
        store: &Store,
        task: &tuki_protocol::ScheduledTask,
    ) -> Result<()> {
        if self.chat.status != ThreadStatus::Ready || !self.accepts_schedule() {
            return Err("Waiting for this conversation to be ready.".into());
        }
        self.dispatch_saved(
            store,
            Some(Wake {
                id: &task.revision,
                children: vec![],
                host: None,
                claim: Some(crate::storage::DispatchClaim::Schedule(json!(task))),
            }),
            task.spec.prompt.clone(),
        )
        .await
    }

    pub(in crate::runtime::conversations) async fn continue_turn(
        &mut self,
        store: &Store,
    ) -> Result<()> {
        if let Some(position) = self.meta.fields["quotaPause"]["rejectedPosition"].as_i64() {
            return self.resend_rejected(store, position).await;
        }
        self.dispatch_saved(store, None, "The previous turn was interrupted. Inspect the workspace and session history for progress, then continue the unfinished request. Avoid repeating completed actions. Ask before repeating anything whose outcome is unclear.".into()).await
    }

    async fn dispatch_saved(
        &mut self,
        store: &Store,
        notification: Option<Wake<'_>>,
        text: String,
    ) -> Result<()> {
        let wake = notification.as_ref().map(|w| w.id);
        let previous = self.meta.fields.clone();
        let slot = self
            .live
            .as_ref()
            .ok_or("Parent disconnected.")?
            .clone()
            .try_reserve_owned()
            .map_err(|_| "The parent adapter is unavailable.")?;
        let position = self.next_position();
        let mut prompt = Prompt {
            text,
            ..Default::default()
        };
        // ACP v1 has no insertion receipt. Give the agent the original request
        // as context for a progress check, never as a blind replay.
        if wake.is_none()
            && let Some(at) = self.meta.fields["quotaPause"]["contextPosition"].as_i64()
        {
            let entry = self
                .entries
                .iter()
                .find(|entry| entry.position == at && entry.fields["type"] == "user")
                .ok_or("Missing interrupted request.")?;
            let original: Prompt = serde_json::from_value(entry.fields.clone())?;
            prompt
                .text
                .push_str("\n\nOriginal request for reference:\n");
            prompt.text.push_str(&original.text);
            prompt.images = original.images;
        }
        let history = if wake.is_none() && self.meta.fields["quotaPause"].is_object() {
            self.handoff_history(&prompt, position)
        } else {
            None
        };
        let queued = QueuedPrompt {
            queued_at: Some(crate::runtime::now()),
            next_model: None,
            id: wake.map(str::to_owned).unwrap_or_else(uuid),
            revision: None,
            prompt,
        };
        let scheduled = match notification.as_ref().and_then(|w| w.claim.as_ref()) {
            Some(crate::storage::DispatchClaim::Schedule(task)) => {
                self.meta.fields["scheduledTurn"] = task["revision"].clone();
                self.meta.fields["stopWhenDone"] = json!(task["spec"]["stopWhenDone"] == true);
                true
            }
            _ => false,
        };
        self.record_dispatch(&queued, history.is_some(), wake.filter(|_| !scheduled));
        self.chat.start_turn(true);
        let mut claim = None;
        if let Some(Wake {
            children,
            host,
            claim: dispatch,
            ..
        }) = notification
        {
            claim = dispatch;
            let entry = &mut self.entries.last_mut().expect("recorded wake").fields;
            if !scheduled {
                entry["wakeChildren"] = json!(children);
            }
            if let Some(host) = host {
                entry["wakeHost"] = json!(host);
            }
        } else {
            self.entries
                .last_mut()
                .expect("recorded continuation")
                .fields["continuation"] = json!(true);
        }
        let result = if let Some(claim) = claim {
            self.save_snapshot(store, json!(self.meta), None, None, None, Some(claim))
                .await
        } else {
            self.save(store).await
        };
        if let Err(error) = result {
            self.entries.pop();
            self.profile.reject();
            self.dirty.retain(|i| *i < self.entries.len());
            self.meta.fields = previous;
            self.chat.finish_work();
            return Err(error);
        }
        let mut prompt = queued.prompt;
        self.schedule_instructions(&mut prompt);
        slot.send(Input::Prompt {
            prompt,
            position,
            history,
            retry: None,
        });
        Ok(())
    }
}

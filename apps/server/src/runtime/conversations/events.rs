use super::failure::{Failure, Stage, ended};
use super::{
    Entry, Result, Store, Thread, ThreadStatus, Value, agent_tools, anchor, array, json, now,
    session_plan, uuid,
};
use agent_tools::secrets::{redact, redact_event, redact_text};
use tuki_protocol::{FailureKind, ServerMessage as Event};

// Transcript entries and viewer fields are JSON. Keep all other routing typed.
fn project(event: &Event) -> Value {
    let mut value = json!(event);
    redact_event(&mut value);
    value
}
fn mask(text: &mut String) {
    redact_text(text, 0, &mut 0);
}

impl Thread {
    pub(in crate::runtime) fn ends_user_turn(&self, event: &Event) -> bool {
        if self.meta.fields["pendingSession"]["type"] == "import" {
            return false;
        }
        match (self.chat.status, event) {
            (ThreadStatus::Working, Event::TurnEnded { stop_reason }) => {
                !self.chat.automated_turn
                    && !matches!(stop_reason.as_str(), "cancelled" | "canceled")
            }
            (ThreadStatus::Working, Event::Error { .. }) => !self.chat.automated_turn,
            (ThreadStatus::Starting, Event::Error { .. }) => {
                self.outbox.queue.front().is_some_and(|queued| {
                    !self.owns_active_task(&queued.id)
                        && self.meta.fields["scheduleStatus"] != "running"
                        && !self.running_workflow()
                })
            }
            _ => false,
        }
    }

    pub(in crate::runtime) fn running_workflow(&self) -> bool {
        self.meta.fields["workflowRunId"]
            .as_str()
            .is_some_and(|id| self.running_for(id))
    }

    #[cfg(test)]
    pub(in crate::runtime) async fn receive_json(
        &mut self,
        store: &Store,
        value: Value,
    ) -> Result<Option<Value>> {
        self.receive(store, serde_json::from_value(value)?).await
    }
    pub async fn receive(&mut self, store: &Store, event: Event) -> Result<Option<Value>> {
        self.idle_since = None;
        let importing = self.meta.fields["pendingSession"]["type"] == "import";
        if matches!(&event, Event::Usage(_)) {
            self.update_usage(project(&event), importing);
            return Ok(None);
        }
        if importing
            && !matches!(
                &event,
                Event::Session { .. }
                    | Event::Error { .. }
                    | Event::Question { .. }
                    | Event::Permission { .. }
                    | Event::Withdraw { .. }
            )
        {
            let m = project(&event);
            self.replay_size += m.to_string().len();
            if self.replay_size > 64 * 1024 * 1024 {
                self.disconnect();
                self.notice("This transcript is too large to import safely.")
            } else {
                self.replay.push(m)
            }
            return Ok(None);
        }
        let mut quota = None;
        let event = match event {
            Event::QuotaExceeded { reset_at, rejected } => {
                if rejected {
                    self.outbox.pending = None;
                    self.saved_outbox = None;
                    self.profile.reject();
                    self.chat.fields["uncertainPrompt"] = Value::Null;
                }
                if self.chat.status == ThreadStatus::Working {
                    quota = Some((reset_at, rejected));
                }
                Event::TurnEnded {
                    stop_reason: if self.chat.status == ThreadStatus::Stopping {
                        "cancelled"
                    } else {
                        "quota_exceeded"
                    }
                    .into(),
                }
            }
            // The agent can finish normally just before it hears about a stop. The
            // person still stopped it, so later messages wait in the paused queue.
            Event::TurnEnded { .. } if self.chat.status == ThreadStatus::Stopping => {
                Event::TurnEnded {
                    stop_reason: "cancelled".into(),
                }
            }
            other => other,
        };
        let failed = matches!(&event, Event::Error { .. });
        let stage = self.failure_stage();
        // Repeat the next step everywhere the failure is reported.
        let (kind, event) = match event {
            Event::Error {
                message,
                kind,
                code,
            } => {
                let failure = Failure {
                    kind,
                    code,
                    message,
                };
                (kind, Event::error(failure.explain(stage)))
            }
            other => (FailureKind::Other, other),
        };
        match event {
            Event::Session {
                mut session_id,
                resumed,
                can_list,
                can_title,
                can_fork,
            } => {
                mask(&mut session_id);
                if !resumed || self.meta.fields["sessionId"] != session_id {
                    self.idle_resume = None;
                }
                for e in std::mem::take(&mut self.replay) {
                    self.content(e, true);
                }
                self.replay_size = 0;
                self.chat.status = ThreadStatus::Ready;
                self.chat.new_session = !resumed;
                self.chat.fields["startingAt"] = Value::Null;
                self.clear_failure();
                // Empty Codex sessions cannot be resumed after process exit.
                if self.is_codex()
                    && self.meta.fields["sessionId"].is_null()
                    && self.meta.fields["pendingSession"].is_null()
                    && !resumed
                {
                    self.chat.fields["preparing"] = json!(true);
                }
                if self.resuming && (!resumed || self.meta.fields["resumeSession"] != session_id) {
                    self.disconnect();
                    self.notice("Could not reconnect to the interrupted session.");
                    return Ok(None);
                }
                if self.meta.fields["quotaPause"]["handoff"] == true
                    && self.meta.fields["resumeSession"].is_null()
                {
                    self.meta.fields["resumeSession"] = json!(session_id);
                }
                self.meta.fields["sessionId"] = json!(session_id);
                self.meta.fields["canList"] = json!(can_list);
                self.meta.fields["canTitle"] = json!(can_title);
                self.meta.fields["canFork"] = json!(can_fork);
                self.meta.fields["pendingSession"] = Value::Null;
                if std::mem::take(&mut self.resuming) {
                    if self.continue_turn(store).await.is_err() {
                        self.disconnect();
                        self.notice("Could not save the continuation. Resume to try again.");
                    }
                } else if !self.front_needs_model() {
                    self.drain_queue(true)?;
                }
            }
            Event::Delegation { .. } => return Ok(Some(project(&event))),
            Event::RewindComplete if self.chat.status == ThreadStatus::Rewinding => {
                self.chat.editing = None;
                self.chat.status = ThreadStatus::Ready;
            }
            Event::Rewound { mut cursor_id } => {
                mask(&mut cursor_id);
                // Another client can rewind this session too. Never discard an
                // active turn or a prompt whose delivery is still uncertain.
                if !matches!(
                    self.chat.status,
                    ThreadStatus::Ready | ThreadStatus::Rewinding
                ) || self.recovering_prompt()
                    || self.outbox.pending.is_some()
                    || self.outbox.steering_id.is_some()
                {
                    self.disconnect();
                    self.notice("Unexpected rewind. Check the agent history before continuing.");
                    return Ok(None);
                }
                let start = self.session_start();
                // The capability gates requests. An agent can move to any known checkpoint.
                if let Some((point, position)) = self.checkpoint(&cursor_id) {
                    let before = point["before"] == true;
                    let remove = |e: &Entry| {
                        (e.position > position || (before && e.position == position))
                            && !session_plan(&e.fields)
                    };
                    let positions: Vec<_> = self
                        .entries
                        .iter()
                        .skip(start)
                        .filter(|e| remove(e))
                        .map(|e| e.position)
                        .collect();
                    // The agent has already changed its history. An earlier
                    // interruption is no longer safe to resume, even on failure.
                    self.clear_interruption();
                    let Ok(notice) = self.save_rewind(store, &cursor_id, positions.clone()).await
                    else {
                        self.disconnect();
                        self.notice("The agent rewound, but Tuki could not save the change. Check the agent history before continuing.");
                        return Ok(None);
                    };
                    self.profile.detach(&positions);
                    self.chat.activity.detach(&positions);
                    self.entries.retain(|e| !remove(e));
                    if let Some(notice) = notice {
                        self.entries.push(notice);
                    }
                    self.rows_removed();
                    if self.task_revision.is_some() {
                        self.task_revision = Some(uuid());
                    }
                    array(&mut self.chat.fields["cursors"]).retain(|c| {
                        c["cursorId"] != cursor_id
                            && self.entries.iter().skip(start).any(|e| {
                                anchor(&e.fields, &self.meta.fields["sessionId"]) == c["anchor"]
                            })
                    });
                    self.clear_suggestions();
                } else {
                    self.disconnect();
                    self.notice(
                        "Unknown checkpoint. Reopen the provider session to check its history.",
                    );
                }
            }
            Event::Suggestions {
                prompts,
                attachments,
                layouts,
            } => {
                self.offer_suggestions(prompts.into_iter().zip(attachments).zip(layouts).map(
                    |((mut text, mut images), mut layout)| {
                        mask(&mut text);
                        for image in &mut images {
                            mask(&mut image.mime_type);
                            mask(&mut image.data);
                            image.name.iter_mut().for_each(mask);
                        }
                        layout.iter_mut().for_each(redact);
                        (text, images, layout)
                    },
                ));
            }
            Event::ProviderList {
                request_id: Some(request_id),
                mut providers,
            } => {
                if self.chat.pending_providers.as_ref() == Some(&request_id) {
                    mask(&mut providers);
                    self.chat.fields["providers"] = json!(providers);
                    self.chat.fields["providersRevision"] =
                        json!(self.chat.pending_providers.take());
                }
            }
            Event::SessionDetails { ref session_id, .. } => {
                if self.listed_session(session_id).is_some() {
                    self.chat.fields["details"] = project(&event);
                }
            }
            Event::Sessions { ref request_id, .. } => {
                // Closing or refreshing the dialog invalidates any older in-flight page.
                if request_id.is_some() && request_id == &self.chat.pending_listing {
                    self.chat.pending_listing = None;
                    self.chat.fields["listing"] = project(&event);
                }
            }
            Event::Commands {
                commands,
                mut skills,
            } => {
                for skill in skills.iter_mut().flatten() {
                    mask(&mut skill.name);
                    mask(&mut skill.description);
                    skill.path.iter_mut().for_each(mask);
                }
                let mut commands = json!(commands);
                redact(&mut commands);
                self.chat.fields["commands"] = commands;
                if self.chat.skills != skills {
                    self.chat.skills = skills;
                    self.chat.fields["contextRevision"] = json!(uuid());
                }
            }
            Event::ModelRejected => {
                let queued = self.applying_model();
                self.chat.pending_settings = self.chat.pending_settings.saturating_sub(1);
                self.chat.pending_model = None;
                if queued {
                    self.pause_model_change();
                } else {
                    self.chat.model_error =
                        Some("Could not apply this model. Choose another model or try again.");
                }
            }
            Event::Config {
                mut options,
                confirmed_config,
                confirmed_mode,
            } => {
                for option in &mut options {
                    mask(&mut option.id);
                    mask(&mut option.name);
                    mask(&mut option.value);
                    for choice in &mut option.choices {
                        mask(&mut choice.id);
                        mask(&mut choice.name);
                        choice.group.iter_mut().for_each(mask);
                        choice.resolved_model.iter_mut().for_each(mask);
                    }
                }
                if let Some(model) = self.chat.options.iter().find(|o| o.id == "model")
                    && !options
                        .iter()
                        .any(|o| o.id == "model" && o.value == model.value)
                {
                    self.invalidate_quota_choice();
                }
                // A label is for display only. A reopened thread can suggest the last
                // confirmed ID without restoring controls from the previous session.
                let model = options.iter().find(|o| o.id == "model");
                self.meta.fields["lastModelId"] =
                    json!(model.map(|option| option.value.as_str()).filter(|id| {
                        !id.trim().is_empty()
                            && id.len() <= 512
                            && !id.contains("[credential hidden]")
                    }));
                let label = model.map(|model| {
                    let choice = model.choices.iter().find(|c| c.id == model.value);
                    let resolved = choice
                        .and_then(|c| c.resolved_model.as_deref())
                        .filter(|name| !name.is_empty());
                    let label = resolved
                        .and_then(|id| model.choices.iter().find(|c| c.id == id))
                        .map(|c| c.name.as_str())
                        .filter(|name| !name.is_empty())
                        .or(resolved)
                        .or_else(|| {
                            choice
                                .map(|c| c.name.as_str())
                                .filter(|name| !name.is_empty())
                        })
                        .unwrap_or(&model.value);
                    &label[..label.floor_char_boundary(256)]
                });
                self.meta.fields["lastModel"] = json!(label);
                if let Some(id) = confirmed_config.as_deref()
                    && let Some(resume) = &mut self.idle_resume
                    && let Some(old) = resume.options.iter_mut().find(|o| o.id == id)
                    && let Some(current) = options.iter().find(|o| o.id == id)
                {
                    // An explicitly confirmed change replaces only that setting.
                    // Never retain newly elevated authority across a disconnect.
                    if id == "mode" && !crate::agent::is_review_mode(&current.value) {
                        self.idle_resume = None;
                    } else {
                        old.value.clone_from(&current.value);
                    }
                }
                self.note_mode(&options);
                self.chat.options = options;
                self.chat.configured = true;
                if confirmed_config.as_deref() == Some("model")
                    && let Some(requested) = self.chat.pending_model.take()
                    && self.chat.applying.is_none()
                    && !self
                        .chat
                        .options
                        .iter()
                        .any(|o| o.id == "model" && o.value == requested)
                {
                    self.chat.model_error = Some(
                        "The agent did not confirm the requested model. Choose another model before sending.",
                    );
                }
                self.confirm_queued_model(confirmed_config.as_deref())?;
                self.chat.approval_revision =
                    self.chat.options.iter().any(|o| o.id == "mode").then(uuid);
                // The adapter publishes its initial configuration immediately after Session.
                if self.chat.status == ThreadStatus::Ready
                    && let Some(model) = self.requested_model.take()
                    && !self
                        .chat
                        .options
                        .iter()
                        .any(|o| o.id == "model" && o.value == model)
                    && self.set_option("model".into(), model).is_err()
                {
                    self.chat.model_error = Some(
                        "Could not select that model. Choose an available model before sending.",
                    );
                }
                if self.chat.pending_mode.is_some()
                    && self.chat.pending_mode.as_deref() == confirmed_mode.as_deref()
                {
                    self.chat.pending_mode = None;
                }
                // A reply to a previous warning cannot accept replacement settings.
                if self.chat.default_error.is_some() {
                    self.chat.fields["defaultRevision"] = json!(uuid());
                }
                let waiting_for_access = self.awaiting_initial_access();
                self.apply_initial_options(confirmed_config.as_deref());
                if waiting_for_access && !self.awaiting_initial_access() {
                    self.drain_queue(true)?;
                }
            }
            Event::Question { .. } | Event::Permission { .. } => {
                let mut m = project(&event);
                self.profile.observe(&m, 0);
                m.as_object_mut().unwrap().remove("toolId");
                if matches!(event, Event::Permission { .. })
                    && self.can_deny_with_note(
                        m["requestId"].as_str().unwrap_or_default(),
                        !m["owner"].is_null(),
                    )
                {
                    m["canDenyWithNote"] = json!(true);
                }
                self.chat.permissions.push(serde_json::from_value(m)?);
            }
            Event::Withdraw { mut request_id } => {
                mask(&mut request_id);
                self.profile.answer(&request_id);
                self.chat.permissions.retain(|p| p.request_id != request_id);
            }
            Event::WorkState { ref state, .. } => {
                if state != "idle" && self.chat.status == ThreadStatus::Ready {
                    self.begin_work();
                    self.meta.fields["running"] = json!(true);
                    self.withdraw_prediction();
                }
                let m = project(&event);
                self.profile.observe(&m, 0);
                self.chat.fields["workState"] = m;
            }
            Event::Notice { mut message, .. } => {
                mask(&mut message);
                self.notice(&message);
            }
            Event::TurnEnded {
                stop_reason: mut outcome,
            }
            | Event::Error {
                message: mut outcome,
                ..
            } => {
                mask(&mut outcome);
                self.settle_repeats();
                self.cancel_open_tools(false);
                self.reconcile_work(failed || outcome != "end_turn");
                let result = self.profile.edit_result(failed || outcome != "end_turn");
                self.profile.finish(failed || self.outbox.pending.is_some());
                self.message_approval = None;
                self.github_approval = None;
                self.secret = None;
                self.turn += 1;
                self.steering = None;
                if self.outbox.steering_id.is_some() {
                    self.chat.paused = true;
                }
                let workflow = self.running_workflow();
                if workflow {
                    self.release_after_run = true;
                }
                if failed {
                    let error = outcome.as_str();
                    // After dispatch a transport error cannot establish that the operation failed.
                    if self.chat.status == ThreadStatus::Working
                        || self.outbox.pending.is_some()
                        || self.workflow_turn_end.is_some()
                    {
                        self.interrupt_task(error);
                    } else {
                        self.finish_task(Err(error));
                    }
                } else {
                    let reason = outcome.as_str();
                    if workflow && self.chat.status != ThreadStatus::Stopping {
                        // Keep the exact task cancellable until the background
                        // worker is idle. A disconnect still interrupts it.
                        self.workflow_turn_end = Some(reason.to_owned());
                    } else {
                        self.finish_turn_task(reason);
                    }
                }
                let usage = self.chat.fields["turnUsage"].take();
                if usage.is_object() {
                    self.record_usage(store, usage).await?
                }
                let normal = !failed && outcome == "end_turn";
                if failed {
                    self.clear_organization();
                    self.organization_revision = uuid();
                }
                if !normal {
                    self.wake_epoch += 1;
                }
                let working = self.chat.status == ThreadStatus::Working;
                self.chat.prediction.finish_turn(normal);
                self.retrying = false;
                if !normal
                    && self.outbox.pending.is_none()
                    && self.handoff_position().is_some()
                    && matches!(
                        self.chat.status,
                        ThreadStatus::Working | ThreadStatus::Stopping
                    )
                {
                    self.retain_unanswered_handoff();
                }
                self.chat.permissions.retain(|p| p.owner.is_some());
                if working || self.chat.status == ThreadStatus::Stopping {
                    self.meta.fields["hasLocalTurn"] = json!(true);
                }
                self.chat.finish_work();
                self.meta.fields["running"] = json!(false);
                self.meta.fields["updated"] = json!(now());
                if let Some((run, stop_when_done)) = self.take_scheduled_turn() {
                    self.scheduled_background =
                        self.meta.fields["scheduleId"].is_null() && self.unfinished_entries();
                    if normal
                        && stop_when_done
                        && self
                            .entries
                            .iter()
                            .rev()
                            .take_while(|entry| entry.fields["type"] != "user")
                            .find(|entry| entry.fields["type"] == "agent")
                            .and_then(|entry| entry.fields["text"].as_str())
                            .filter(|text| text.len() < 128)
                            .and_then(|text| serde_json::from_str::<Value>(text).ok())
                            .is_some_and(|reply| reply == json!({"schedule":"done"}))
                    {
                        self.meta.fields["completedSchedule"] = json!(run);
                    }
                }
                if self.meta.fields["scheduleStatus"] == "running" {
                    self.release_after_run = true;
                    self.meta.fields["scheduleStatus"] = json!(if failed {
                        "failed"
                    } else if normal {
                        "completed"
                    } else {
                        "stopped"
                    });
                }
                if failed {
                    let new_session = self.chat.new_session;
                    self.disconnect();
                    let sign_in = kind == FailureKind::SignIn;
                    let unanswered = stage == Stage::Unanswered;
                    if unanswered && kind == FailureKind::Rejected && self.clearing() {
                        self.offer_new_thread();
                    } else if !(unanswered
                        && sign_in
                        && self.requeue_refused(store, new_session).await?)
                    {
                        let starting = stage == Stage::Starting;
                        if starting || sign_in {
                            self.set_failure(kind, &outcome);
                        }
                        if !starting && sign_in {
                            self.notice(if stage == Stage::Partial {
                                "The agent stopped before it finished. Review any changes before continuing."
                            } else {
                                "The agent stopped before it answered."
                            });
                        } else if !starting {
                            self.recover_or_notice(store, &outcome).await?;
                        }
                    }
                } else if !normal {
                    self.recover_delivery();
                    if let Some((at, rejected)) = quota {
                        self.pause_for_quota(at, rejected);
                    } else if outcome == "cancelled" {
                        self.notice("Stopped");
                    } else if stage == Stage::Unanswered
                        && matches!(outcome.as_str(), "error" | "refusal")
                        && self.clearing()
                    {
                        self.offer_new_thread();
                    } else {
                        self.notice(&ended(&outcome, stage == Stage::Partial));
                    }
                    self.chat.paused = !self.outbox.queue.is_empty();
                }
                // A mid-turn failure can leave only a transcript notice. Background
                // viewers need the outcome without loading the notice or its text.
                if working
                    && !normal
                    && !matches!(outcome.as_str(), "cancelled" | "canceled")
                    && self.meta.fields["agentFailure"].is_null()
                    && self.meta.fields["quotaPause"].is_null()
                {
                    self.meta.fields["turnFailed"] = json!(true);
                }
                // Include any failure notice, but never attach results to the next queued prompt.
                let changes = self.turn_changes.take();
                if (changes.is_some() || result.is_some())
                    && let Some((index, last)) = self.entries.iter_mut().enumerate().next_back()
                {
                    if let Some(summary) = changes {
                        last.fields["turnChanges"] = json!(summary);
                    }
                    if let Some(result) = result {
                        last.fields["editResult"] = json!(result);
                    }
                    self.dirty.push(index);
                }
                if normal && working {
                    self.drain_queue(true)?
                }
            }
            Event::ProviderList {
                request_id: None, ..
            } => {}
            _ => self.record_content(project(&event), false, Some(&event)),
        }
        if self.scheduled_background && !self.unfinished_entries() {
            self.scheduled_background = false;
        }
        if self.release_after_run
            && !self.schedule_active()
            && let Some(reason) = self.workflow_turn_end.take()
        {
            self.finish_turn_task(&reason);
            self.drain_queue(true)?;
        }
        if self.release_after_run
            && !self.schedule_active()
            && self.outbox.queue.is_empty()
            && self.meta.draft.is_empty()
            && self.outbox.images.is_empty()
        {
            self.disconnect();
        }
        Ok(None)
    }
}

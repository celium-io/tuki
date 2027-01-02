//! A single decision belongs to one stopped prompt and one provider session.
use super::{Arc, Data, Hub, Input, Result, Store, Thread, json, now, uuid};

impl Thread {
    pub(super) fn pause_for_quota(&mut self, reset_at: Option<u64>, rejected: bool) {
        self.notice("Provider usage limit reached.");
        let Some(entry) = self
            .entries
            .iter()
            .rev()
            .find(|e| e.fields["type"] == "user")
        else {
            return;
        };
        if !self.meta.fields["sessionId"].is_string()
            || self.outbox.pending.is_some()
            || entry.fields["taskId"].is_string()
            || entry.fields["automated"] == true
            || self.meta.fields["workflowRunId"].is_string()
            || self.meta.fields["scheduleStatus"].is_string()
        {
            return;
        }
        let position = rejected.then_some(entry.position);
        let source = self
            .chat
            .options
            .iter()
            .find(|o| o.id == "model")
            .and_then(|o| o.choices.iter().find(|choice| choice.id == o.value));
        let context = (!rejected
            && entry.fields["messageId"].is_null()
            && entry.fields["continuation"] != true)
            .then_some(entry.position);
        self.meta.fields["resumeSession"] = self.meta.fields["sessionId"].clone();
        self.meta.fields["quotaPause"] = json!({
            "id": uuid(), "resetAt": reset_at, "scheduled": false,
            "rejectedPosition": position, "source": source, "contextPosition": context
        });
        // Retain the transcript event for export. The recovery card owns the warning.
        if let Some(notice) = self.entries.last_mut() {
            notice.fields["quotaDecision"] = json!(true);
        }
    }

    fn check_quota(&self, ticket: &str) -> Result<()> {
        if self.meta.fields["quotaPause"]["id"] != ticket
            || self.resuming
            || self.meta.fields["archived"] == true
        {
            return Err("This usage limit is no longer awaiting a decision.".into());
        }
        Ok(())
    }

    pub(super) fn invalidate_quota_choice(&mut self) {
        if self.meta.fields["quotaPause"].is_object() {
            self.meta.fields["quotaPause"]["scheduled"] = json!(false);
            self.meta.fields["quotaPause"]["id"] = json!(uuid());
        }
    }

    pub(in crate::runtime) async fn schedule_quota(
        &mut self,
        store: &Store,
        ticket: &str,
        schedule: bool,
    ) -> Result<()> {
        self.check_quota(ticket)?;
        let previous = self.meta.fields["quotaPause"].clone();
        if schedule
            && (self.busy()
                || self.quota_blocked()
                || self.chat.next_model.is_some()
                || previous["resetAt"].as_u64().is_none_or(|at| at <= now())
                || self.meta.fields["resumeSession"] != self.meta.fields["sessionId"])
        {
            return Err("No future reset is available for this session.".into());
        }
        if previous["scheduled"] == schedule {
            return Ok(());
        }
        self.meta.fields["quotaPause"]["scheduled"] = json!(schedule);
        self.meta.fields["quotaPause"]["id"] = json!(uuid());
        if let Err(error) = self.save(store).await {
            self.meta.fields["quotaPause"] = previous;
            return Err(error);
        }
        Ok(())
    }

    pub(in crate::runtime) async fn dismiss_quota(
        &mut self,
        store: &Store,
        ticket: &str,
    ) -> Result<()> {
        self.check_quota(ticket)?;
        let previous = self.meta.fields.clone();
        self.clear_interruption();
        if let Err(error) = self.save(store).await {
            self.meta.fields = previous;
            return Err(error);
        }
        Ok(())
    }

    pub(in crate::runtime) fn quota_blocked(&self) -> bool {
        self.direct_model_pending()
            || self.chat.pending_settings > 0
            || self.chat.model_error.is_some()
            || self.has_active_task()
            || self.background_work()
            || !self.chat.permissions.is_empty()
    }
    pub(in crate::runtime) async fn resume_quota(
        &mut self,
        hub: &Arc<Hub>,
        ticket: &str,
    ) -> Result<()> {
        self.check_quota(ticket)?;
        if self.quota_blocked() {
            return Err("Finish pending work and confirm the model first.".into());
        }
        if self.chat.next_model.is_some() {
            return Err("Reset the next model before resuming.".into());
        }
        if self.meta.fields["quotaPause"]["scheduled"] == true {
            self.invalidate_quota_choice();
        }
        self.resume_saved(hub).await
    }

    // The adapter explicitly rejected the request before inserting it. Reuse the
    // transcript row and attachments, but send a new request with a fresh key.
    pub(super) async fn resend_rejected(&mut self, store: &Store, position: i64) -> Result<()> {
        let (index, entry) = self
            .entries
            .iter()
            .enumerate()
            .skip(self.session_start())
            .rev()
            .find(|(_, e)| {
                e.fields["type"] == "user"
                    && e.position == position
                    && e.fields["messageId"].is_null()
            })
            .ok_or("The rejected prompt is unavailable.")?;
        let prompt = serde_json::from_value(entry.fields.clone())?;
        let slot = self
            .live
            .clone()
            .ok_or("Agent disconnected.")?
            .try_reserve_owned()
            .map_err(|_| "Agent unavailable.")?;
        let history = self.handoff_history(&prompt, position);
        let with_history = history.is_some();
        let input = Input::Prompt {
            history,
            prompt: self.outgoing_prompt(prompt, position),
            position,
            retry: None,
        };
        let previous = self.meta.fields.clone();
        self.clear_interruption();
        if with_history {
            self.entries[index].fields["withHistory"] = json!(true);
            self.dirty.push(index);
        }
        self.meta.fields["running"] = json!(true);
        self.begin_work();
        self.profile.start(position, None);
        if let Err(error) = self.save(store).await {
            self.meta.fields = previous;
            self.chat.finish_work();
            self.retain_unanswered_handoff();
            self.profile.reject();
            return Err(error);
        }
        self.chat.start_turn(false);
        slot.send(input);
        Ok(())
    }
}

impl Hub {
    pub(in crate::runtime) async fn resume_due_quotas(self: &Arc<Self>, data: &mut Data, now: u64) {
        let due: Vec<_> = data
            .threads
            .iter()
            .filter_map(|(id, t)| {
                let pause = &t.meta.fields["quotaPause"];
                (pause["scheduled"] == true && pause["resetAt"].as_u64()? <= now)
                    .then(|| (id.clone(), self.available_provider(data, &t.meta.provider)))
            })
            .collect();
        for (id, enabled) in due {
            let Some(t) = data.threads.get_mut(&id) else {
                continue;
            };
            let Some(ticket) = t.meta.fields["quotaPause"]["id"]
                .as_str()
                .map(str::to_owned)
            else {
                continue;
            };
            if !enabled || t.resume_quota(self, &ticket).await.is_err() {
                t.invalidate_quota_choice();
                t.notice("Could not resume automatically. Review the session and try again.");
            }
            if t.save(&self.store).await.is_err() {
                tracing::warn!("Could not save quota recovery");
            }
            self.notify();
        }
    }
}

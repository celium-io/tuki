use super::{Result, Thread, ThreadStatus, json, uuid};
use tuki_protocol::{ConfigOption, NextModel};

pub(super) fn effort(key: &str) -> bool {
    matches!(
        key,
        "reasoning" | "reasoning_effort" | "thought_level" | "effort"
    )
}

pub(in crate::runtime) fn available<'a>(
    options: &'a [ConfigOption],
    matches: impl Fn(&str) -> bool,
    value: &str,
) -> Option<&'a ConfigOption> {
    let mut matching = options.iter().filter(|o| matches(&o.id));
    let option = matching.next()?;
    (matching.next().is_none() && option.choices.iter().any(|c| c.id == value)).then_some(option)
}

impl Thread {
    pub(super) fn has_initial_options(&self) -> bool {
        (self.chat.configured && self.chat.auto_access.is_some())
            || ["initialEffort", "initialMode"]
                .iter()
                .any(|k| self.meta.fields[*k].is_string())
    }

    pub(super) fn awaiting_initial_access(&self) -> bool {
        self.chat.auto_access.is_some()
            || (!self.chat.defaults_ready && self.meta.fields["initialMode"].is_string())
    }

    pub(in crate::runtime) fn checking_defaults(&self) -> bool {
        self.requested_model.is_some() && self.meta.fields["initialModel"].is_string()
            || self.has_initial_options()
                && (!self.chat.defaults_ready
                    || self.chat.pending_settings != 0
                    || self.chat.default_error.is_some())
    }

    pub(super) fn require_default_review(&mut self, warning: &'static str) {
        if !self.outbox.queue.is_empty() {
            self.chat.paused = true;
        }
        self.chat.default_error = Some(warning);
        self.chat.fields["defaultRevision"] = json!(uuid());
    }

    // A paused model selection gets no new settings event on queue edits or resume.
    pub(super) fn continue_initial_access(&mut self) {
        if self.awaiting_initial_access()
            && self.chat.configured
            && self.chat.default_error.is_none()
        {
            self.apply_initial_options(None);
        }
    }

    // The model reply replaces the option list. Only then can we discover
    // which effort levels and approval modes this account actually supports.
    pub(super) fn apply_initial_options(&mut self, confirmed: Option<&str>) {
        if self.chat.status != ThreadStatus::Ready
            || self.chat.pending_settings != 0
            || self.chat.model_error.is_some()
            || self.requested_model.is_some()
        {
            return;
        }
        // A reviewed suggestion can already have its first prompt bound to a model.
        // Choose it before looking up access in the replacement options.
        if self.awaiting_initial_access()
            && self.front_needs_model()
            && (self.chat.paused || !self.prepare_queued_model())
        {
            return;
        }
        if let Some(model) = self.meta.fields["initialModel"].as_str()
            && !available(&self.chat.options, |id| id == "model", model)
                .is_some_and(|o| o.value == model)
        {
            self.chat.model_error =
                Some("The saved model is unavailable. Choose an available model before sending.");
            return;
        }
        if !self.has_initial_options() {
            return;
        }
        for (field, matches, warning) in [
            (
                "initialEffort",
                effort as fn(&str) -> bool,
                "Saved effort unavailable. Review the agent settings before sending.",
            ),
            (
                "initialMode",
                (|s: &str| s == "mode") as fn(&str) -> bool,
                "Saved approval mode unavailable. Review approvals before sending.",
            ),
        ] {
            let fallback = self.chat.auto_access.filter(|_| field == "initialMode");
            let Some(wanted) = self.meta.fields[field].as_str().or(fallback) else {
                continue;
            };
            let option = available(&self.chat.options, matches, wanted).filter(|option| {
                field != "initialMode"
                    || crate::runtime::preferences::auto_access(&self.meta.provider) != Some(wanted)
                    || crate::runtime::preferences::offers_auto(option, wanted)
            });
            if option.is_some_and(|o| o.value == wanted) {
                continue;
            }
            // Only an unrequested fallback may be absent. A saved choice or
            // a mode withdrawn after the request still needs review.
            if fallback.is_some()
                && option.is_none()
                && self.chat.initial_change.as_deref() != Some(field)
                && self.chat.default_error.is_none()
            {
                continue;
            }
            if self.chat.defaults_ready
                || self.chat.initial_change.as_deref() == Some(field)
                || self.chat.initial_change.as_deref() == Some("initialMode")
                || option.is_none()
            {
                self.require_default_review(warning);
                return;
            }
            if field == "initialMode"
                && !crate::agent::is_review_mode(wanted)
                && fallback != Some(wanted)
                && self.chat.access_default.is_none()
            {
                self.require_default_review(
                    "Confirm the saved approval mode in the model picker before sending.",
                );
                return;
            }
            if self.chat.default_error.is_some() && confirmed.is_none() {
                return;
            }
            let key = option.unwrap().id.clone();
            if self.apply_option(key, wanted.to_owned()).is_err() {
                self.require_default_review(warning);
            } else {
                self.chat.initial_change = Some(field.to_owned());
            }
            return;
        }
        self.chat.initial_change = None;
        self.chat.access_default = None;
        self.chat.auto_access = None;
        self.chat.defaults_ready = true;
        self.chat.default_error = None;
    }

    fn validate_model(&self, selection: &NextModel) -> Result<&ConfigOption> {
        let model = available(&self.chat.options, |id| id == "model", &selection.model)
            .ok_or("Choose an available model.")?;
        if let Some(level) = &selection.effort {
            available(&self.chat.options, effort, level).ok_or("Choose an available effort.")?;
        }
        Ok(model)
    }

    pub(in crate::runtime) fn stage_model(
        &mut self,
        provider: &str,
        session_id: &str,
        selection: NextModel,
    ) -> Result<()> {
        if self.applying_model() {
            return Err("Wait for the queued model change to finish.".into());
        }
        if !matches!(
            self.chat.status,
            ThreadStatus::Working | ThreadStatus::Ready
        ) || self.meta.provider != provider
            || self.meta.fields["sessionId"] != session_id
            || self.live.is_none()
        {
            return Err("The session changed. Choose a model again.".into());
        }
        let model = self.validate_model(&selection)?;
        self.chat.next_model =
            (model.value != selection.model || selection.effort.is_some()).then_some(selection);
        self.invalidate_quota_choice();
        Ok(())
    }

    // A later message can be moved before an earlier one and switch settings.
    // Bind each queued message to the model and effort visible when it was sent.
    pub(in crate::runtime) fn queued_selection(&self) -> Option<NextModel> {
        if self.chat.status != ThreadStatus::Working && self.outbox.queue.is_empty() {
            return None;
        }
        let options = &self.chat.options;
        let model = options.iter().find(|o| o.id == "model")?;
        let current = available(options, |id| id == "model", &model.value)?;
        let level = options
            .iter()
            .find(|o| effort(&o.id))
            .and_then(|o| available(options, effort, &o.value));
        Some(NextModel {
            model: current.value.clone(),
            effort: level.map(|o| o.value.clone()),
        })
    }

    pub(in crate::runtime) fn applying_model(&self) -> bool {
        self.chat.applying.is_some()
            || (self.chat.pending_settings > 0 && !self.chat.paused && self.front_needs_model())
    }

    pub(in crate::runtime) fn direct_model_pending(&self) -> bool {
        self.requested_model.is_some()
            || (self.chat.pending_model.is_some() && self.chat.applying.is_none())
    }

    // A queued selection waits for outstanding settings and then verifies
    // its own model. An unbound prompt would instead inherit the old model.
    pub(in crate::runtime) fn model_blocks_queue(&self) -> bool {
        self.direct_model_pending() && !self.front_needs_model()
    }

    pub(super) fn front_needs_model(&self) -> bool {
        self.outbox
            .queue
            .front()
            .is_some_and(|item| item.next_model.is_some())
    }

    fn scheduled_prompt(&self) -> bool {
        self.meta.fields["scheduleStatus"] == "running"
            && self
                .outbox
                .queue
                .front()
                .is_some_and(|p| p.id == self.meta.id)
    }

    pub(super) fn pause_model_change(&mut self) {
        self.chat.applying = None;
        if self.scheduled_prompt() {
            self.take_scheduled_turn();
            self.outbox_mut().queue.pop_front();
            self.chat.paused = !self.outbox.queue.is_empty();
            self.meta.fields["scheduleStatus"] = super::json!("failed");
            self.release_after_run = true;
            self.notice("The agent could not confirm the scheduled model. The prompt was not sent. Edit the scheduled task to choose another model.");
            return;
        }
        if self
            .outbox
            .queue
            .front()
            .is_some_and(|p| self.owns_active_task(&p.id))
        {
            self.finish_task(Err(
                "The child could not confirm the requested model. The task was not sent.",
            ));
            self.chat.paused = !self.outbox.queue.is_empty();
            self.notice("The requested model was unavailable or refused. The task was not sent.");
            return;
        }
        self.chat.paused = true;
        self.notice("The agent could not confirm the queued model or effort. Your message is still queued. Check the model before resuming.");
    }

    // First change the model, then look up effort in the replacement settings.
    // Never pop a prompt until the adapter confirms both requested values.
    pub(super) fn prepare_queued_model(&mut self) -> bool {
        if self.applying_model() {
            return false;
        }
        let Some(target) = self
            .outbox
            .queue
            .front()
            .and_then(|p| p.next_model.as_ref())
        else {
            return true;
        };
        let Some(model) = available(&self.chat.options, |id| id == "model", &target.model) else {
            self.pause_model_change();
            return false;
        };
        let (key, value) = if model.value != target.model {
            (model.id.clone(), target.model.clone())
        } else if let Some(level) = &target.effort {
            let Some(option) = available(&self.chat.options, effort, level) else {
                self.pause_model_change();
                return false;
            };
            if option.value == *level {
                return true;
            }
            (option.id.clone(), level.clone())
        } else {
            return true;
        };
        if self.apply_option(key.clone(), value.clone()).is_err() {
            self.pause_model_change();
        } else {
            self.chat.applying = Some((key, value));
        }
        false
    }

    pub(super) fn confirm_queued_model(&mut self, confirmed: Option<&str>) -> Result<()> {
        if self
            .chat
            .next_model
            .as_ref()
            .is_some_and(|selection| self.validate_model(selection).is_err())
        {
            self.chat.next_model = None;
            self.notice(
                "The agent stopped offering your next model or effort. Choose a model again.",
            );
        }
        if confirmed.is_some() {
            self.chat.pending_settings = self.chat.pending_settings.saturating_sub(1);
        }
        let Some(target) = self
            .outbox
            .queue
            .front()
            .and_then(|p| p.next_model.as_ref())
        else {
            return Ok(());
        };
        if let Some((key, value)) = &self.chat.applying {
            if confirmed != Some(key) {
                return Ok(());
            }
            if !available(&self.chat.options, |id| id == key, value)
                .is_some_and(|o| &o.value == value)
                || !available(&self.chat.options, |id| id == "model", &target.model)
                    .is_some_and(|o| o.value == target.model)
            {
                self.pause_model_change();
                return Ok(());
            }
            self.chat.applying = None;
        } else if (self.has_active_task() || self.scheduled_prompt())
            && self.validate_model(target).is_err()
        {
            // Save a terminal receipt with this configuration event. A missing
            // choice must never leave a delegated prompt waiting for a retry.
            self.pause_model_change();
            return Ok(());
        }
        self.drain()
    }
}

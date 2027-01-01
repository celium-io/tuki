use super::super::{Arc, Hub, Prompt, QueuedPrompt, Result, Thread, uuid};

impl Thread {
    pub(in crate::runtime) async fn submit(
        &mut self,
        hub: &Arc<Hub>,
        text: String,
        links: Vec<String>,
        attachment_ids: Vec<String>,
        suggested_draft_id: Option<String>,
        steer_turn: Option<String>,
    ) -> Result<Option<crate::agent::steering::Confirmation>> {
        let images = self.draft_files(&attachment_ids)?;
        let files = &self.meta.draft_files;
        let file_offsets = (!files.is_empty()).then(|| {
            let end = text.encode_utf16().count() as u32;
            files
                .iter()
                .map(|f| f.at)
                .chain(std::iter::repeat(end))
                .take(images.len())
                .collect()
        });
        let layout = match (&self.outbox.suggestion, suggested_draft_id) {
            (None, None) => None,
            (Some(draft), Some(id)) if draft.id == id && text.trim() == self.meta.draft.trim() => {
                if draft.provider != self.meta.provider || draft.handoff != self.handoff_position()
                {
                    return Err("This suggestion came from a previous agent. Edit the draft before sending.".into());
                }
                Some(draft.layout.clone())
            }
            _ => {
                return Err(
                    "The suggested draft changed. Review the current draft before sending.".into(),
                );
            }
        };
        // Project links are inferred from typed text. An agent suggestion already
        // contains exactly the resources the user reviewed.
        let links = if layout.is_some() { Vec::new() } else { links };
        let prompt = Prompt {
            text,
            images,
            links,
            layout,
            file_offsets,
        };
        if let Some(turn) = &steer_turn {
            self.check_direction(turn)?;
            if !Self::plain_direction(&prompt) || self.chat.next_model.is_some() {
                return Err("Queue messages with files, commands or a different model.".into());
            }
        }
        let prev_len = self.outbox.queue.len();
        self.enqueue_prompt(
            hub,
            self.chat
                .next_model
                .clone()
                .or_else(|| self.queued_selection()),
            prompt,
            false,
        )?;
        if steer_turn.is_some() {
            self.reserve_direction(prev_len);
        }
        let selected = self.chat.next_model.take();
        let images = std::mem::take(&mut self.outbox_mut().images);
        let suggestion = self.outbox.suggestion.take();
        let draft = std::mem::take(&mut self.meta.draft);
        let draft_files = std::mem::take(&mut self.meta.draft_files);
        let revision = self.advance_draft();
        let generation = self.meta.draft_generation;
        self.meta.draft_generation = generation.wrapping_add(1);
        if let Err(error) = self.save(&hub.store).await {
            // Only a queued submission can be rolled back. An in-flight
            // prompt may have already reached the adapter.
            if self.outbox.queue.len() > prev_len {
                self.outbox_mut().queue.pop_back();
                if steer_turn.is_some() {
                    self.outbox.steering_id = None;
                }
                self.chat.next_model = selected;
                self.outbox.images = images;
                self.outbox.suggestion = suggestion;
                self.meta.draft = draft;
                self.meta.draft_files = draft_files;
                self.meta.draft_generation = generation;
                self.meta.draft_revision = revision;
            }
            return Err(error);
        }
        steer_turn.map(|_| self.send_reserved(prev_len)).transpose()
    }

    pub(in crate::runtime) fn checkout_pending(&self) -> bool {
        self.meta.fields["newWorktree"] == true || self.preparing_checkout.upgrade().is_some()
    }

    pub(super) fn enqueue_prompt(
        &mut self,
        hub: &Arc<Hub>,
        next_model: Option<tuki_protocol::NextModel>,
        prompt: Prompt,
        save_first: bool,
    ) -> Result<()> {
        // Both ordinary sends and copies from another thread must wait for
        // a direct selection. Queued selections have their own dispatch gate.
        if self.checkout_pending() {
            return Err("Prepare the new worktree before sending.".into());
        }
        if self.checking_defaults() {
            if let Some(error) = self.chat.default_error {
                return Err(error.into());
            }
            if self.live.is_none() {
                self.connect(hub)?;
            }
            return Err("Wait for the agent to confirm the new thread settings.".into());
        }
        if self.direct_model_pending() {
            return Err(tuki_protocol::WorkspaceErrorCode::ModelPending.into());
        }
        if self.chat.model_error.is_some() {
            return Err(tuki_protocol::WorkspaceErrorCode::ModelRequired.into());
        }
        // Agents that start on first send confirm the choice before dispatch.
        let next_model = next_model.or_else(|| {
            self.initial_model().map(|model| tuki_protocol::NextModel {
                model,
                effort: None,
            })
        });
        self.outbox_mut().queue.push_back(QueuedPrompt {
            queued_at: Some(crate::runtime::now()),
            next_model,
            id: uuid(),
            revision: None,
            prompt,
        });
        if self.recovering_prompt() || self.chat.editing.is_some() {
            self.chat.paused = true;
        }
        if !self.chat.paused
            && let Err(error) = if self.live.is_some() {
                self.drain_queue(save_first)
            } else {
                self.connect(hub)
            }
        {
            // Dispatch only pops the front on success.
            self.outbox_mut().queue.pop_back();
            return Err(error);
        }
        Ok(())
    }
}

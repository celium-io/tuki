use super::super::{
    Attachment, Prompt, QueuedPrompt, Recover, Result, Store, Thread, Value, json, now, uuid,
};
use tuki_protocol::{DraftFile, FailureKind};

impl Thread {
    // Only a lost, unanswered first prompt can be restored safely.
    fn lost_first_prompt(&self, error: &str) -> Option<usize> {
        if self.outbox.pending.is_some() || !self.is_codex() {
            return None;
        }
        let session = self.meta.fields["sessionId"].as_str()?;
        if session.is_empty() || error != crate::agent::EMPTY_CODEX_SESSION {
            return None;
        }
        let mut turns = self
            .entries
            .iter()
            .enumerate()
            .skip(self.session_start())
            .filter(|(_, e)| e.fields["type"] != "notice");
        let (index, first) = turns.next()?;
        (first.fields["type"] == "user" && turns.next().is_none()).then_some(index)
    }
    pub(in crate::runtime::conversations) async fn recover_or_notice(
        &mut self,
        store: &Store,
        error: &str,
    ) -> Result<()> {
        let Some(index) = self.lost_first_prompt(error) else {
            self.notice(error);
            return Ok(());
        };
        for key in ["sessionId", "canFork", "canList", "canTitle"] {
            self.meta.fields[key] = Value::Null
        }
        // An agent may explicitly send a follow-up, but a failed automated
        // prompt must never become a user's draft or resumable queue item.
        if self.entries[index].fields["taskId"].is_string() {
            self.notice(error);
            return Ok(());
        }
        let prompt: Prompt = serde_json::from_value(self.entries[index].fields.clone())?;
        let position = self.entries.remove(index).position;
        self.rows_removed();
        self.profile.detach(&[position]);
        if self.meta.draft.is_empty()
            && self.outbox.queue.is_empty()
            && self.outbox.images.is_empty()
        {
            self.remember_layout(prompt.layout);
            self.advance_draft();
            self.meta.draft = prompt.text;
            self.outbox_mut().images = prompt.images.into_iter().map(Attachment::from).collect();
            if let Some(offsets) = prompt.file_offsets {
                self.meta.draft_files = self
                    .outbox
                    .images
                    .iter()
                    .zip(offsets)
                    .map(|(file, at)| DraftFile {
                        id: file.id.clone(),
                        at,
                    })
                    .collect();
            }
            self.notice("Codex restarted before the first message. Your message is back in the composer. Send it to start a new session.");
        } else {
            self.outbox_mut().queue.push_front(QueuedPrompt {
                queued_at: Some(crate::runtime::now()),
                next_model: None,
                id: uuid(),
                revision: None,
                prompt,
            });
            self.chat.paused = true;
            self.notice("Codex restarted. Your message is first in the paused queue.");
        }
        self.save_recovery(store, position).await
    }

    pub(in crate::runtime::conversations) async fn hold_unsent(
        &mut self,
        store: &Store,
        position: i64,
        reason: &str,
    ) -> Result<()> {
        self.requeue(store, position, reason).await?;
        Ok(())
    }

    /// Hold a message that the agent refused until someone signs in.
    /// An accepted message has an ID and never returns to the queue. Neither does
    /// one with an open receipt, because the agent may already have it.
    pub(in crate::runtime::conversations) async fn requeue_refused(
        &mut self,
        store: &Store,
        new_session: bool,
    ) -> Result<bool> {
        let Some(position) = self
            .entries
            .iter()
            .rev()
            .find(|e| e.fields["type"] == "user")
            .filter(|e| e.fields["messageId"].is_null() && self.outbox.pending.is_none())
            .map(|e| e.position)
        else {
            return Ok(false);
        };
        self.set_failure(
            FailureKind::SignIn,
            "This agent needs you to sign in before it can answer. Sign in, then resume the queue.",
        );
        // Another agent can take the message while no session has seen one.
        if new_session
            && self
                .entries
                .iter()
                .filter(|e| matches!(e.fields["type"].as_str(), Some("user" | "agent")))
                .count()
                == 1
        {
            for key in ["sessionId", "canFork", "canList", "canTitle"] {
                self.meta.fields[key] = Value::Null;
            }
        }
        self.requeue(
            store,
            position,
            "Your message is first in the paused queue.",
        )
        .await
    }

    async fn requeue(&mut self, store: &Store, position: i64, reason: &str) -> Result<bool> {
        let Some(index) = self.entries.iter().position(|e| {
            e.position == position
                && e.fields["type"] == "user"
                && e.fields["taskId"].is_null()
                && e.fields["automated"] != true
        }) else {
            return Ok(false);
        };
        let prompt = serde_json::from_value(self.entries[index].fields.clone())?;
        self.entries.remove(index);
        self.rows_removed();
        self.profile.detach(&[position]);
        self.outbox_mut().queue.push_front(QueuedPrompt {
            queued_at: Some(now()),
            next_model: None,
            id: uuid(),
            revision: None,
            prompt,
        });
        self.chat.paused = true;
        // Another attempt with the same result adds nothing to the history.
        if self
            .entries
            .last()
            .is_none_or(|e| e.fields["type"] != "notice" || e.fields["text"] != reason)
        {
            self.notice(reason);
        }
        self.save_recovery(store, position).await?;
        Ok(true)
    }

    async fn save_recovery(&mut self, store: &Store, position: i64) -> Result<()> {
        store
            .run(Recover {
                thread: json!(self.meta),
                position,
                entry: json!(self.entries.last().expect("recovery notice")),
                outbox: self.saved_queue(),
            })
            .await?;
        self.saved_outbox = Some(self.outbox_revision);
        Ok(())
    }
}

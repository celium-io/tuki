use super::{Entry, Prompt, Result, Store, Thread, ThreadStatus, Truncate, json, uuid};
use crate::session::file_position;
use serde::Deserialize;
use tuki_protocol::MessageCheckpoint;

// Remain in edit mode between session_rewound and its separate RPC reply.
// A prompt arriving on either side of the update must stay paused.
pub(in crate::runtime) struct Edit {
    cursor: String,
    prompt: Option<Prompt>,
    revision: u32,
}

impl Thread {
    pub(in crate::runtime) fn checkpoint_revision(&self) -> Option<String> {
        if self.chat.status != ThreadStatus::Ready
            || self.busy()
            || self.recovering_prompt()
            || self.outbox.pending.is_some()
            || self.meta.fields["archived"] == true
            || !self.chat.fields["cursors"]
                .as_array()
                .is_some_and(|c| !c.is_empty())
        {
            return None;
        }
        // A replay can assign the same position and message ID to new content.
        Some(format!(
            "{}:{}:{}",
            self.archive_revision, self.generation, self.transcript_revision
        ))
    }

    pub(super) fn checkpoint_entry(&self, point: &MessageCheckpoint) -> Result<Option<&Entry>> {
        if self.checkpoint_revision().as_ref() != Some(&point.revision) {
            return Err("This conversation changed. Review the message again.".into());
        }
        let unavailable = "This message checkpoint is unavailable.";
        let (cursor, position) = self.checkpoint(&point.cursor_id).ok_or(unavailable)?;
        let entry = self
            .entries
            .binary_search_by_key(&position, |e| e.position)
            .ok()
            .map(|i| &self.entries[i])
            .ok_or(unavailable)?;
        let row = &entry.fields;
        if point.position != position || row["messageId"] != point.message_id {
            return Err(unavailable.into());
        }
        // Forking after an answer has no user prompt to restore.
        if row["type"] == "agent" && cursor["before"] == false {
            return Ok(None);
        }
        if row["type"] != "user"
            || cursor["before"] != true
            || entry.is_delegation_notice()
            || row["continuation"] == true
            || row["automated"] == true
            || row["promptChanged"] == true
            || row["taskId"].is_string()
        {
            return Err(unavailable.into());
        }
        Ok(Some(entry))
    }

    pub(super) fn checkpoint_prompt(&self, point: &MessageCheckpoint) -> Result<Option<Prompt>> {
        let Some(entry) = self.checkpoint_entry(point)? else {
            return Ok(None);
        };
        let prompt = Prompt::deserialize(&entry.fields)?;
        Self::check_attachments(&[], &prompt.images)?;
        if (prompt.text.trim().is_empty() && prompt.images.is_empty())
            || prompt
                .images
                .iter()
                .any(|image| image.data.is_empty() != image.stored.is_some())
            || prompt.file_offsets.as_ref().is_some_and(|offsets| {
                offsets.len() != prompt.images.len()
                    || !offsets.is_sorted()
                    || offsets
                        .iter()
                        .any(|at| file_position(&prompt.text, *at).is_none())
            })
        {
            return Err("The original message or its attachments are unavailable.".into());
        }
        Ok(Some(prompt))
    }

    fn empty_draft(&self, revision: u32) -> bool {
        self.meta.draft_revision == revision
            && self.meta.draft.is_empty()
            && self.outbox.images.is_empty()
            && self.outbox.suggestion.is_none()
    }

    pub(in crate::runtime) async fn edit_from_here(
        &mut self,
        point: MessageCheckpoint,
        draft_revision: u32,
    ) -> Result<()> {
        let prompt = self
            .checkpoint_prompt(&point)?
            .ok_or("Choose a user message to edit.")?;
        if !self.empty_draft(draft_revision) {
            return Err(
                "Review your draft and attachments before editing an earlier message.".into(),
            );
        }
        // A rewind removes the source entry. Verify its files before asking the agent.
        crate::runtime::attachments::check_stored(&self.meta.id, &prompt.images).await?;
        self.rewind(point.cursor_id.clone())?;
        self.chat.editing = Some(Edit {
            cursor: point.cursor_id,
            prompt: Some(prompt),
            revision: draft_revision,
        });
        Ok(())
    }

    pub(super) async fn save_rewind(
        &mut self,
        store: &Store,
        cursor: &str,
        positions: Vec<i64>,
    ) -> Result<Option<Entry>> {
        let edit = self
            .chat
            .editing
            .as_mut()
            .filter(|e| e.cursor == cursor)
            .and_then(|e| Some((e.prompt.take()?, e.revision)));
        let Some((prompt, revision)) = edit else {
            store
                .run(Truncate {
                    thread: json!(self.meta),
                    outbox: None,
                    notice: None,
                    positions,
                })
                .await?;
            return Ok(None);
        };
        let previous = self.meta.clone();
        let restore = self.empty_draft(revision);
        // A previous queue review cannot authorize sending against new history.
        let old_revision = self
            .outbox
            .queue
            .front_mut()
            .map(|item| item.revision.replace(uuid()));
        if restore {
            self.restore_prompt_draft(prompt);
            self.meta.draft_generation = self.meta.draft_generation.wrapping_add(1);
            self.chat.paused = !self.outbox.queue.is_empty();
        } else {
            // Another viewer typed while the agent was rewinding. Keep both.
            self.pause_prompt(prompt);
        }
        let notice = (!restore).then(|| {
            self.next_entry(json!({
                "type": "notice",
                "text": "Your draft changed. The original message is first in the paused queue."
            }))
        });
        let result = store
            .run(Truncate {
                thread: json!(self.meta),
                outbox: Some(self.saved_queue()),
                notice: notice.as_ref().map(|entry| json!(entry)),
                positions,
            })
            .await;
        if let Err(error) = result {
            self.meta = previous;
            if restore {
                self.outbox.images.clear();
                self.outbox.suggestion = None;
            } else {
                self.outbox.queue.pop_front();
            }
            if let (Some(item), Some(old)) = (self.outbox.queue.front_mut(), old_revision) {
                item.revision = old;
            }
            return Err(error);
        }
        self.saved_outbox = Some(self.outbox_revision);
        Ok(notice)
    }
}

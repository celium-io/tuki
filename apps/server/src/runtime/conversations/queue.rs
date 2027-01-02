mod attachments;
mod dispatch;
mod drafts;
mod recovery;
mod review;
mod steering;
mod submit;
mod suggestions;

use super::{Arc, Hub, Result, Thread, uuid};
use crate::session::file_position;

// An edit can be made before another window's upload arrives, or from the
// plain-text queue editor. Keep the file with the unchanged part of the text.
pub(in crate::runtime) fn move_file(old: &str, new: &str, at: u32) -> u32 {
    let prefix: u32 = old
        .chars()
        .zip(new.chars())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf16() as u32)
        .sum();
    if at <= prefix {
        return at;
    }
    let suffix: u32 = old
        .chars()
        .rev()
        .zip(new.chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf16() as u32)
        .sum();
    let from_end = (old.encode_utf16().count() as u32).saturating_sub(at);
    (new.encode_utf16().count() as u32 - suffix.min(from_end)).max(prefix)
}

impl Thread {
    pub(in crate::runtime) fn resume_queue(
        &mut self,
        hub: &Arc<Hub>,
        revision: &str,
    ) -> Result<()> {
        if self.chat.editing.is_some() {
            return Err("Wait for the message edit to finish.".into());
        }
        self.require_free_queue()?;
        if self.applying_model() {
            return Err("Wait for the queued model change to finish.".into());
        }
        if self.model_blocks_queue() {
            return Err(tuki_protocol::WorkspaceErrorCode::ModelPending.into());
        }
        if self.recovering_prompt() || self.outbox.pending.is_some() {
            return Err("Resolve the previous prompt before resuming.".into());
        }
        if self.queue_revision().as_deref() != Some(revision) {
            return Err(
                "The queue changed. Review the messages and their order before resuming.".into(),
            );
        }
        if let Some(error) = self.chat.default_error {
            return Err(error.into());
        }
        self.chat.paused = false;
        self.continue_initial_access();
        self.connect(hub)
    }

    /// Queued messages belong to the person who wrote them, so they survive a
    /// change of agent. Settings and layouts came from the previous agent.
    pub(super) fn detach_queue(&mut self) {
        if self.outbox.queue.is_empty() {
            return;
        }
        for queued in &mut self.outbox_mut().queue {
            // A switch before the first delivery has no handoff entry. Invalidate
            // the previous agent's review even when the text stays the same.
            queued.revision = Some(uuid());
            queued.next_model = None;
            queued.prompt.layout = None;
        }
    }

    /// Nothing in the queue reached an agent or can leave without a decision.
    pub(super) fn queue_undelivered(&self) -> bool {
        if self.outbox.steering_id.is_some() {
            return false;
        }
        self.outbox.queue.is_empty()
            || (self.chat.paused
                && self.outbox.pending.is_none()
                && !self.recovering_prompt()
                && !self.has_active_task())
    }

    fn queued_index(&self, id: &str, revision: Option<&str>) -> Result<usize> {
        self.require_free_queue()?;
        if self.applying_model() {
            return Err("Wait for the queued model change to finish.".into());
        }
        let index = self
            .outbox
            .queue
            .iter()
            .position(|item| item.id == id)
            .ok_or("This message is no longer queued.")?;
        if self.outbox.queue[index].revision.as_deref() != revision {
            return Err("This queued message changed. Review the latest version.".into());
        }
        Ok(index)
    }

    pub(in crate::runtime) fn edit_queued(
        &mut self,
        id: &str,
        revision: Option<&str>,
        text: String,
        links: Option<Vec<String>>,
        file_offsets: Option<Vec<u32>>,
    ) -> Result<()> {
        let index = self.queued_index(id, revision)?;
        if self.owns_active_task(id) {
            return Err("A delegated task cannot be edited.".into());
        }
        let prompt = &self.outbox.queue[index].prompt;
        if text.trim().is_empty() && prompt.images.is_empty() {
            return Err("Enter a message or remove the queued prompt.".into());
        }
        if links.is_none() && !prompt.links.is_empty() {
            return Err("Edit prompts with project file references in the composer.".into());
        }
        if let Some(offsets) = &file_offsets
            && (prompt.file_offsets.is_none()
                || offsets.len() != prompt.images.len()
                || !offsets.is_sorted()
                || offsets.iter().any(|at| file_position(&text, *at).is_none()))
        {
            return Err("Invalid attachment positions.".into());
        }
        let item = &mut self.outbox_mut().queue[index];
        item.prompt.layout = None;
        if let Some(offsets) = file_offsets {
            item.prompt.file_offsets = Some(offsets);
        } else if let Some(offsets) = &mut item.prompt.file_offsets {
            for at in offsets {
                *at = move_file(&item.prompt.text, &text, *at);
            }
        }
        item.prompt.text = text;
        item.prompt.links = links.unwrap_or_default();
        item.revision = Some(uuid());
        Ok(())
    }

    pub(in crate::runtime) fn move_queued(
        &mut self,
        id: &str,
        revision: Option<&str>,
        order: &[String],
        before: Option<&str>,
    ) -> Result<()> {
        let index = self.queued_index(id, revision)?;
        if !self.outbox.queue.iter().map(|item| &item.id).eq(order) {
            return Err("The queue order changed. Review it again.".into());
        }
        if self.owns_active_task(id) || before.is_some_and(|next| self.owns_active_task(next)) {
            return Err("A delegated task must stay first.".into());
        }
        let mut destination = match before {
            Some(next) => order
                .iter()
                .position(|other| other == next)
                .ok_or("Choose a message in this queue.")?,
            None => order.len(),
        };
        if destination > index {
            destination -= 1;
        }
        if destination != index {
            let queue = &mut self.outbox_mut().queue;
            let item = queue.remove(index).expect("validated queue index");
            queue.insert(destination, item);
        }
        Ok(())
    }

    pub(in crate::runtime) fn remove_queued(
        &mut self,
        id: &str,
        revision: Option<&str>,
    ) -> Result<()> {
        let index = self.queued_index(id, revision)?;
        self.outbox_mut().queue.remove(index);
        if self.owns_active_task(id) {
            self.finish_task(Err("cancelled"));
        }
        if self.outbox.queue.is_empty() {
            self.chat.paused = false;
            self.continue_initial_access();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::conversations::{
        Attachment, Input, PromptImage, Store, ThreadStatus, json, mpsc,
    };
    use crate::storage::{Operation, Storage};

    pub(super) struct Reject;
    impl Storage for Reject {
        fn execute(&mut self, _: Operation) -> Result<serde_json::Value> {
            Err("Write failed".into())
        }
    }

    #[tokio::test]
    async fn failed_dispatch_preserves_the_queue_and_retries_the_file_once() -> Result<()> {
        let queue = json!([
            {"id":"a","revision":"r","text":"file","fileOffsets":[2],
             "images":[{"mimeType":"text/plain","data":"QQ=="}]},
            {"id":"b","text":"next"}
        ]);
        let mut thread = Thread::new(
            json!({"id":"t","workspace":"project","provider":"claude"}),
            vec![],
            json!({"queue":queue}),
        )?;
        let (tx, mut rx) = mpsc::channel(2);
        thread.live = Some(tx);
        thread.chat.status = ThreadStatus::Ready;
        thread.chat.paused = false;
        thread.dispatch_saved_queue(&Store::new(Reject)).await;
        assert!(thread.chat.paused);
        assert_eq!(json!(thread.outbox.queue), queue);
        assert!(rx.try_recv().is_err());

        let store = Store::in_memory();
        thread.chat.paused = false;
        thread.dispatch_saved_queue(&store).await;
        let Input::Prompt { prompt, .. } = rx.try_recv()? else {
            panic!("Expected a prompt");
        };
        assert_eq!(prompt.text, "file");
        assert_eq!(prompt.file_offsets, Some(vec![2]));
        assert_eq!(json!(prompt.images), queue[0]["images"]);
        assert!(rx.try_recv().is_err());
        let saved = store.run(Operation::Outbox { id: thread.id() }).await?;
        assert_eq!(saved["queue"], json!([queue[1]]));
        Ok(())
    }

    #[tokio::test]
    async fn reordered_edits_and_revisions_survive_restart_without_staged_uploads() -> Result<()> {
        let store = Store::in_memory();
        let meta = json!({"id":"t","workspace":"project","provider":"claude"});
        let old = json!({"queue":[{"id":"a","text":"same"},{"id":"b","text":"same","images":[{"mimeType":"text/plain","data":"QQ=="}]}]});
        let mut thread = Thread::new(meta.clone(), vec![], old)?;
        thread.uploads.push(Attachment::from(PromptImage {
            stored: None,
            name: None,
            mime_type: "image/png".into(),
            data: "staged".into(),
        }));
        thread.edit_queued(
            "b",
            None,
            "revised".into(),
            Some(vec!["file:///project/a".into()]),
            None,
        )?;
        let revision = thread.outbox.queue[1].revision.clone().unwrap();
        thread.move_queued("b", Some(&revision), &["a".into(), "b".into()], Some("a"))?;
        thread.save(&store).await?;
        let saved = store
            .run(crate::storage::Operation::Outbox { id: thread.id() })
            .await?;
        assert!(!saved.to_string().contains("staged"));
        let mut restored = Thread::new(meta, vec![], saved)?;
        assert!(restored.chat.paused);
        assert!(restored.uploads.is_empty());
        assert!(restored.remove_queued("b", None).is_err());
        assert!(
            restored
                .edit_queued("b", Some(&revision), "drop reference".into(), None, None)
                .is_err()
        );
        let first = &restored.outbox.queue[0];
        assert_eq!(first.id, "b");
        assert_eq!(first.prompt.text, "revised");
        assert_eq!(first.prompt.images[0].data, "QQ==");
        assert_eq!(first.prompt.links, ["file:///project/a"]);
        restored.remove_queued("b", Some(&revision))?;
        assert_eq!(restored.outbox.queue[0].id, "a");
        Ok(())
    }

    #[tokio::test]
    async fn legacy_queue_ids_survive_draft_edits_and_reopening() -> Result<()> {
        let store = Store::in_memory();
        let meta = json!({"id":"t","workspace":"project","provider":"claude"});
        let old = json!({"queue":[{"text":"same"},{"text":"same"}],"images":[{"mimeType":"text/plain","data":"QQ=="}]});
        let mut thread = Thread::new(meta.clone(), vec![], old)?;
        thread.save(&store).await?;
        let ids: Vec<_> = thread.outbox.queue.iter().map(|p| p.id.clone()).collect();
        assert_ne!(ids[0], ids[1]);
        thread.meta.draft = "changed".into();
        thread.save(&store).await?;
        let saved = store
            .run(crate::storage::Operation::Outbox { id: thread.id() })
            .await?;
        let reopened = Thread::new(meta, vec![], saved)?;
        assert!(reopened.chat.paused);
        assert_eq!(reopened.outbox.images[0].id, thread.outbox.images[0].id);
        assert_eq!(reopened.outbox.images[0].image.data, "QQ==");
        assert_eq!(
            reopened
                .outbox
                .queue
                .iter()
                .map(|p| p.id.clone())
                .collect::<Vec<_>>(),
            ids
        );
        Ok(())
    }
}

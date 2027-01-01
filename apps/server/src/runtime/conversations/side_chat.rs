use crate::runtime::{Arc, CreateSideChat, Hub, Remove, Result, Viewer, json, uuid};
use tuki_protocol::Prompt;

impl Hub {
    pub(in crate::runtime) async fn new_side_chat(
        self: &Arc<Self>,
        viewer: &mut Viewer,
        parent_id: &str,
        handoff_position: Option<i64>,
        draft: String,
        command: Option<String>,
    ) -> Result<String> {
        self.require_thread_folder(parent_id).await?;
        let mut d = self.data.lock().await;
        viewer.check_connected()?;
        let parent = d.thread(parent_id)?;
        if parent.handoff_position() != handoff_position {
            return Err("The agent changed. Review this thread and try again.".into());
        }
        if parent.meta.fields["sideChat"] == true || parent.meta.fields["archived"] == true {
            return Err("Open an active main thread to start a side chat.".into());
        }
        if let Some(raw) = &command {
            if parent.suggested_draft_id().is_some()
                || &parent.meta.draft != raw
                || !matches!(raw.split_whitespace().next(), Some("/side" | "/btw"))
                || raw
                    .trim()
                    .split_once(char::is_whitespace)
                    .map_or("", |(_, question)| question.trim())
                    != draft
            {
                return Err("The command changed. Review the draft and try again.".into());
            }
            if !parent.outbox.images.is_empty() {
                return Err(
                    "Open a side chat and attach files there. Your attachments are still here."
                        .into(),
                );
            }
        }
        parent
            .retain_composer(&self.store, &viewer.connection)
            .await?;
        viewer.check_connected()?;
        let consumed_revision = command
            .as_ref()
            .map(|_| parent.meta.draft_revision.wrapping_add(1));
        let root = parent.meta.workspace.clone();
        let provider = Some(parent.meta.provider.clone());
        let extra = json!({"sideChat":true, "parentId":parent_id, "sideContext":parent.continuation_context(),
            "setup":parent.meta.fields["setup"], "draft":draft});
        let mut child = d.new_thread(root, provider, extra)?;
        if draft.is_empty() {
            child.unused_side_chat_owner = Arc::downgrade(&viewer.connection);
        }
        let submit = command.is_some() && !draft.is_empty();
        if submit {
            child
                .outbox_mut()
                .queue
                .push_back(crate::runtime::conversations::QueuedPrompt {
                    queued_at: Some(crate::runtime::now()),
                    next_model: None,
                    revision: None,
                    id: uuid(),
                    prompt: Prompt {
                        text: draft,
                        images: vec![],
                        ..Default::default()
                    },
                });
            child.meta.draft.clear();
        }
        // Persist the new draft or queue and consume the slash command together.
        self.store
            .run(CreateSideChat {
                thread: json!(child.meta),
                outbox: child.saved_queue(),
                consumed_revision,
            })
            .await?;
        if let Some(revision) = consumed_revision {
            let parent = d.thread(parent_id)?;
            parent.meta.draft.clear();
            parent.meta.draft_revision = revision;
        }
        let id = child.id();
        d.threads.insert(id.clone(), child);
        if submit {
            d.thread(&id)?.connect(self)?;
        }
        Ok(id)
    }

    pub(in crate::runtime) async fn discard_unused_side_chat(
        &self,
        viewer: &mut Viewer,
        id: &str,
    ) -> Result<()> {
        let mut d = self.data.lock().await;
        viewer.check_connected()?;
        let t = d.thread(id)?;
        if t.unused_side_chat_owner.as_ptr() != Arc::as_ptr(&viewer.connection)
            || t.meta.fields["sideChat"] != true
            || t.meta.fields["archived"] == true
            || t.meta.fields["pinned"] == true
            || t.meta.fields["title"] != "New thread"
            || t.busy()
            || !t.entries.is_empty()
            || !t.meta.draft.is_empty()
            || !t.meta.draft_files.is_empty()
            || t.outbox.pending.is_some()
            || !t.outbox.queue.is_empty()
            || !t.outbox.images.is_empty()
            || !t.outbox.stash.is_empty()
            || d.threads
                .values()
                .any(|other| other.meta.fields["parentId"] == id)
        {
            return Ok(());
        }
        self.store
            .run(Remove {
                boards: Default::default(),
                ids: vec![id.into()],
                parent: None,
                replacement: None,
            })
            .await?;
        d.threads.remove(id);
        crate::runtime::attachments::delete(id).await;
        Ok(())
    }
}

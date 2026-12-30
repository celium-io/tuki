use super::super::{Attachment, DraftSuggestion, Result, Store, Thread, ThreadStatus, Value, uuid};

impl Thread {
    // A handoff invalidates the layout for delivery, but the unchanged text
    // must still be treated as agent-authored until the user edits it.
    pub(in crate::runtime) fn suggested_draft_id(&self) -> Option<&str> {
        self.outbox
            .suggestion
            .as_ref()
            .map(|draft| draft.id.as_str())
    }

    pub(in crate::runtime) fn discard_layout(&mut self) {
        if self.outbox.suggestion.is_some() {
            self.outbox_mut().suggestion = None;
        }
    }

    pub(super) fn remember_layout(&mut self, layout: Option<Vec<Value>>) {
        self.outbox_mut().suggestion = layout.map(|layout| DraftSuggestion {
            id: uuid(),
            provider: self.meta.provider.clone(),
            handoff: self.handoff_position(),
            layout,
        });
    }

    pub(in crate::runtime) async fn use_suggestion(
        &mut self,
        store: &Store,
        id: &str,
    ) -> Result<()> {
        if self.chat.status != ThreadStatus::Ready
            || !self.meta.draft.is_empty()
            || !self.outbox.images.is_empty()
        {
            return Err("Review the current draft before choosing a suggestion.".into());
        }
        let prompt = self
            .chat
            .suggestions
            .get(id)
            .ok_or("This suggestion is no longer available.")?;
        Self::check_attachments(&[], &prompt.images)?;
        let prompt = prompt.clone();
        let revision = self.advance_draft();
        self.meta.draft = prompt.text;
        self.outbox_mut().images = prompt.images.into_iter().map(Attachment::from).collect();
        self.remember_layout(prompt.layout);
        if let Err(error) = self.save(store).await {
            // Choosing a suggestion requires an empty draft. A failed write
            // must leave the same choice available in every window.
            self.meta.draft_revision = revision;
            self.meta.draft.clear();
            self.outbox.images.clear();
            self.outbox.suggestion = None;
            return Err(error);
        }
        self.touch_draft();
        Ok(())
    }
}

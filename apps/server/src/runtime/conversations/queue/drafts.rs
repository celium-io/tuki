use super::super::{Result, Store, Thread, uuid};
use super::move_file;
use crate::session::file_position;
use tuki_protocol::{DraftFile, DraftInsertion};

impl Thread {
    pub(in crate::runtime) async fn insert_draft_text(
        &mut self,
        store: &Store,
        insertion: DraftInsertion,
        text: &str,
    ) -> Result<()> {
        if self.meta.fields["archived"] == true || self.meta.draft != insertion.draft {
            return Err("The draft changed. Review it again.".into());
        }
        if text.trim().is_empty() || self.meta.draft.len() + text.len() > 32_000 {
            return Err("Keep the complete draft within 32 KB.".into());
        }
        let offset =
            file_position(&self.meta.draft, insertion.at).ok_or("Invalid draft position.")?;
        let slot = self.insertion_slot(&insertion)?;
        let shift = text.encode_utf16().count() as u32;
        for file in &mut self.meta.draft_files[slot..] {
            file.at += shift;
        }
        let suggestion = if self.outbox.suggestion.is_some() {
            self.outbox_mut().suggestion.take()
        } else {
            None
        };
        self.meta.draft.insert_str(offset, text);
        if let Err(error) = self.save(store).await {
            self.meta.draft = insertion.draft;
            for file in &mut self.meta.draft_files[slot..] {
                file.at -= shift;
            }
            self.outbox.suggestion = suggestion;
            return Err(error);
        }
        self.touch_draft();
        Ok(())
    }

    pub(in crate::runtime) fn stash_prompt(&mut self, draft: String) -> Result<()> {
        if self.meta.draft != draft {
            return Err("Your draft changed. Review it before stashing.".into());
        }
        if draft.trim().is_empty() || draft.len() > 32_000 {
            return Err("Stash up to 32 KB of prompt text.".into());
        }
        if self.outbox.stash.len() >= 30 {
            return Err("Remove a stashed prompt before saving another.".into());
        }
        self.outbox_mut().stash.insert(
            0,
            tuki_protocol::StashedPrompt {
                id: uuid(),
                text: draft,
            },
        );
        self.outbox.suggestion = None;
        self.meta.draft.clear();
        self.meta.draft_files.clear();
        Ok(())
    }
    fn stash_index(&self, id: &str) -> Result<usize> {
        self.outbox
            .stash
            .iter()
            .position(|p| p.id == id)
            .ok_or_else(|| "This prompt is no longer stashed.".into())
    }
    pub(in crate::runtime) fn restore_prompt(&mut self, id: &str, draft: &str) -> Result<()> {
        if self.meta.draft != draft {
            return Err("Your draft changed. Review it before restoring.".into());
        }
        let item = &self.outbox.stash[self.stash_index(id)?];
        if !draft.is_empty() {
            self.meta.draft.push_str("\n\n");
        }
        self.meta.draft.push_str(&item.text);
        self.discard_layout();
        self.touch_draft();
        Ok(())
    }

    pub(in crate::runtime) fn delete_stashed_prompt(&mut self, id: &str) -> Result<()> {
        let index = self.stash_index(id)?;
        self.outbox_mut().stash.remove(index);
        Ok(())
    }

    pub(in crate::runtime) async fn reuse_text(
        &mut self,
        store: &Store,
        expected: tuki_protocol::ReviewedDraft,
        draft: String,
    ) -> Result<()> {
        if self.meta.fields["archived"] == true
            || expected.provider != self.meta.provider
            || expected.draft != self.meta.draft
            || expected.files != self.meta.draft_files
            || !self
                .outbox
                .images
                .iter()
                .map(|a| &a.id)
                .eq(&expected.attachment_ids)
        {
            return Err("The draft changed. Review the conversation before reusing text.".into());
        }
        // Unlike typing, the editor waits for this save before applying the undoable edit.
        let suggestion = if self.outbox.suggestion.is_some() {
            self.outbox_mut().suggestion.take()
        } else {
            None
        };
        self.edit_draft(draft, None)?;
        if self.save(store).await.is_err() {
            self.meta.draft = expected.draft;
            self.meta.draft_files = expected.files;
            self.outbox.suggestion = suggestion;
            return Err("Could not save the replacement. Your draft is unchanged.".into());
        }
        Ok(())
    }

    pub(super) fn insertion_slot(&self, edit: &DraftInsertion) -> Result<usize> {
        let anchors = &self.meta.draft_files;
        match &edit.before {
            Some(id) => Ok(anchors
                .iter()
                .position(|f| &f.id == id && f.at == edit.at)
                .ok_or("Attachments changed. Review the draft again.")?),
            None => Ok(anchors.partition_point(|file| file.at <= edit.at)),
        }
    }

    pub(in crate::runtime) fn edit_draft(
        &mut self,
        draft: String,
        files: Option<Vec<DraftFile>>,
    ) -> Result<()> {
        // A text edit can move existing anchors. Only RemoveImage can drop a
        // file, and an out-of-date viewer cannot reintroduce an old upload.
        let mut files = files.unwrap_or_default().into_iter().peekable();
        let mut current = self.meta.draft_files.clone();
        for file in &mut current {
            file.at = if let Some(edit) = files.next_if(|f| f.id == file.id) {
                if file_position(&draft, edit.at).is_none() {
                    return Err("Invalid attachment position.".into());
                }
                edit.at
            } else {
                move_file(&self.meta.draft, &draft, file.at)
            };
        }
        if files.next().is_some() {
            return Err("Attachments changed. Review the draft again.".into());
        }
        current.sort_by_key(|file| file.at);
        self.discard_layout();
        self.meta.draft = draft;
        self.meta.draft_files = current;
        self.touch_draft();
        Ok(())
    }
}

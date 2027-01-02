use super::super::{Arc, Attachment, Hub, Prompt, PromptImage, Result, Store, Thread};
use crate::session::file_position;
use tuki_protocol::{DraftFile, DraftInsertion};

// A stable sort leaves loose uploads after the inline files in their original order.
pub(super) fn draft_order(files: &[DraftFile], item: &Attachment) -> usize {
    files
        .iter()
        .position(|file| file.id == item.id)
        .unwrap_or(files.len())
}

fn next_receipt(
    last: Option<&tuki_protocol::AttachmentShare>,
    next: &tuki_protocol::AttachmentShare,
) -> bool {
    uuid::Uuid::parse_str(&next.id).is_ok_and(|key| key.to_string() == next.id)
        && last.is_none_or(|saved| saved.id != next.id)
        && last.map_or(0, |saved| saved.revision).checked_add(1) == Some(next.revision)
}

impl Thread {
    pub(in crate::runtime) async fn insert_text_file(
        &mut self,
        store: &Store,
        id: &str,
        revision: u32,
        generation: u32,
        files: Vec<DraftFile>,
    ) -> Result<()> {
        if self.meta.fields["archived"] == true
            || revision != self.meta.draft_revision
            || generation != self.meta.draft_generation
            || self.meta.draft_files != files
        {
            return Err("The draft changed. Review the attachment again.".into());
        }
        let slot = files
            .iter()
            .position(|file| file.id == id)
            .ok_or("This file is no longer in the draft.")?;
        let offset =
            file_position(&self.meta.draft, files[slot].at).ok_or("Invalid draft position.")?;
        let index = self
            .outbox
            .images
            .iter()
            .position(|item| {
                item.id == id && item.image.mime_type == "text/plain" && item.image.stored.is_none()
            })
            .ok_or("Choose a plain text attachment.")?;
        let image = &self.outbox.images[index].image;
        use base64::{Engine, prelude::BASE64_STANDARD};
        let bytes = BASE64_STANDARD
            .decode(&image.data)
            .map_err(|_| "Invalid document.")?;
        let text = String::from_utf8(bytes).map_err(|_| "Expected a UTF-8 document.")?;
        // Textareas normalize newlines. Keep offsets in the same units as the editor.
        let text = text.replace("\r\n", "\n").replace('\r', "\n");
        let shift = text.encode_utf16().count() as u32;
        let attachment = self.outbox_mut().images.remove(index);
        let suggestion = self.outbox.suggestion.take();
        self.meta.draft_files.remove(slot);
        for file in &mut self.meta.draft_files[slot..] {
            file.at += shift;
        }
        self.meta.draft.insert_str(offset, &text);
        self.advance_draft();
        if let Err(error) = self.save(store).await {
            self.meta.draft_revision = revision;
            self.meta
                .draft
                .replace_range(offset..offset + text.len(), "");
            self.meta.draft_files = files;
            self.outbox.images.insert(index, attachment);
            self.outbox.suggestion = suggestion;
            return Err(error);
        }
        self.touch_draft();
        Ok(())
    }

    pub(in crate::runtime) fn check_attachment_target(
        &self,
        provider: &str,
        handoff_position: Option<i64>,
    ) -> Result<()> {
        if self.meta.provider != provider || self.handoff_position() != handoff_position {
            return Err("The destination agent changed. Choose the thread again.".into());
        }
        Ok(())
    }

    pub(in crate::runtime) fn draft_files(&self, ids: &[String]) -> Result<Vec<PromptImage>> {
        let attachments = &self.outbox.images;
        if !attachments.iter().map(|item| &item.id).eq(ids) {
            return Err("Attachments changed. Review them before sending.".into());
        }
        // Validate upload IDs first, then deliver files in the order shown in the editor.
        let files = &self.meta.draft_files;
        let mut ordered: Vec<_> = attachments.iter().collect();
        if !files.is_empty() {
            ordered.sort_by_key(|item| draft_order(files, item));
        }
        Ok(ordered.into_iter().map(|a| a.image.clone()).collect())
    }

    pub(in crate::runtime) fn check_attachments(
        current: &[Attachment],
        images: &[PromptImage],
    ) -> Result<()> {
        let bytes: usize = current
            .iter()
            .map(|a| &a.image)
            .chain(images)
            .map(|i| i.data.len())
            .sum();
        if current.len() + images.len() > 8 {
            return Err("Attach up to eight files.".into());
        }
        if bytes > 12 * 1024 * 1024 {
            return Err("Inline attachments can total up to 9 MiB.".into());
        }
        current
            .iter()
            .map(|a| &a.image)
            .chain(images)
            .try_for_each(Self::check_attachment_name)
    }

    pub(in crate::runtime) fn check_attachment_name(image: &PromptImage) -> Result<()> {
        let Some(name) = image.name.as_deref() else {
            return Ok(());
        };
        if name.trim().is_empty()
            || matches!(name, "." | "..")
            || name.chars().count() > 255
            || name.contains(['/', '\\'])
            || name.chars().any(|c| {
                c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
        {
            return Err("Invalid attachment name. Choose the file again.".into());
        }
        Ok(())
    }

    pub(in crate::runtime) async fn remove_image(&mut self, store: &Store, id: &str) -> Result<()> {
        let index = self
            .outbox
            .images
            .iter()
            .position(|a| a.id == id)
            .ok_or("This attachment was already removed.")?;
        let image = self.outbox_mut().images.remove(index);
        let suggestion = self.outbox.suggestion.take();
        let files = self.meta.draft_files.clone();
        self.meta.draft_files.retain(|file| file.id != id);
        if let Err(error) = self.save(store).await {
            self.outbox_mut().images.insert(index, image);
            self.outbox.suggestion = suggestion;
            self.meta.draft_files = files;
            return Err(error);
        }
        if self.draft_owns_upload(&image.image) {
            crate::runtime::attachments::discard(&self.meta.id, &image.image).await;
        }
        Ok(())
    }

    // An interrupted prompt can put a file from sent history back in the draft.
    pub(in crate::runtime::conversations) fn draft_owns_upload(&self, image: &PromptImage) -> bool {
        let Some(file) = &image.stored else {
            return false;
        };
        !self.entries.iter().any(|entry| {
            entry.fields["images"]
                .as_array()
                .is_some_and(|images| images.iter().any(|img| img["stored"]["id"] == file.id))
        }) && !self.outbox.queue.iter().any(|p| {
            p.prompt.images.iter().any(|img| {
                img.stored
                    .as_ref()
                    .is_some_and(|stored| stored.id == file.id)
            })
        })
    }

    pub(in crate::runtime) async fn receive_upload(
        &mut self,
        hub: &Arc<Hub>,
        images: Vec<PromptImage>,
        insertion: Option<DraftInsertion>,
        upload: Option<tuki_protocol::AttachmentShare>,
    ) -> Result<()> {
        let Some(upload) = upload else {
            return self.receive_files(hub, images, None, insertion).await;
        };
        // A later batch supersedes the ID, but cannot make a delayed retry fresh.
        if !next_receipt(self.outbox.last_upload.as_ref(), &upload) {
            return Err("Check the draft before attaching these files again.".into());
        }
        let previous = self.outbox.last_upload.replace(upload);
        if let Err(error) = self.receive_files(hub, images, None, insertion).await {
            self.outbox.last_upload = previous;
            return Err(error);
        }
        Ok(())
    }

    pub(in crate::runtime) async fn receive_share(
        &mut self,
        hub: &Arc<Hub>,
        images: Vec<PromptImage>,
        text: Option<String>,
        share: Option<tuki_protocol::AttachmentShare>,
    ) -> Result<()> {
        // Older viewers have no retry identity. Preserve their one-shot behavior.
        let Some(share) = share else {
            return self.receive_files(hub, images, text, None).await;
        };
        if !next_receipt(self.outbox.last_share.as_ref(), &share) {
            return Err("Check the destination before sharing these files again.".into());
        }
        // Both paths save the outbox before dispatch. A later share can replace
        // the ID, but the revision still prevents a delayed retry from writing.
        let previous = self.outbox.last_share.replace(share);
        if let Err(error) = self.receive_files(hub, images, text, None).await {
            self.outbox.last_share = previous;
            return Err(error);
        }
        Ok(())
    }

    pub(in crate::runtime) async fn receive_files(
        &mut self,
        hub: &Arc<Hub>,
        images: Vec<PromptImage>,
        text: Option<String>,
        insertion: Option<DraftInsertion>,
    ) -> Result<()> {
        if let Some(text) = text {
            // A copy belongs to the sender. It must not use or clear the
            // destination's draft, its attachments or its staged selection.
            let model = self.queued_selection();
            self.enqueue_prompt(
                hub,
                model,
                Prompt {
                    text,
                    images,
                    ..Default::default()
                },
                true,
            )?;
            if let Err(error) = self.save(&hub.store).await {
                self.outbox_mut().queue.pop_back();
                return Err(error);
            }
            return Ok(());
        }
        Self::check_attachments(&self.outbox.images, &images)?;
        if let Some(edit) = &insertion
            && (edit.draft != self.meta.draft || file_position(&edit.draft, edit.at).is_none())
        {
            return Err("The draft changed. Paste the file again.".into());
        }
        let len = self.outbox.images.len();
        let slot = match &insertion {
            Some(edit) => self.insertion_slot(edit)?,
            None => self.meta.draft_files.len(),
        };
        let count = images.len();
        let suggestion = self.outbox.suggestion.take();
        self.outbox_mut()
            .images
            .extend(images.into_iter().map(Attachment::from));
        if let Some(edit) = &insertion {
            self.meta.draft_files.splice(
                slot..slot,
                self.outbox.images[len..].iter().map(|image| DraftFile {
                    id: image.id.clone(),
                    at: edit.at,
                }),
            );
        }
        if let Err(error) = self.save(&hub.store).await {
            self.outbox_mut().images.truncate(len);
            if insertion.is_some() {
                self.meta.draft_files.drain(slot..slot + count);
            }
            self.outbox.suggestion = suggestion;
            return Err(error);
        }
        self.touch_draft();
        Ok(())
    }
}

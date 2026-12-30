use super::super::{Attachment, Entry, PromptImage, Result, Store, Thread};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use tuki_protocol::{DraftInsertion, PlanCommentSource};

impl Entry {
    // Checklist items have no stable IDs. Bind the visible order and identity
    // to this row without making progress-only updates invalidate a review.
    pub(in crate::runtime) fn plan_version(&self) -> Option<String> {
        let row = &self.fields;
        if row["type"] == "work" && row["kind"] == "tool" && row["childPlan"] != true {
            let plan = row.get("declinedPlan")?.as_str()?;
            let identity = (self.position, &row["time"], &row["owner"], &row["id"], plan);
            return Some(
                URL_SAFE_NO_PAD.encode(Sha256::digest(serde_json::to_vec(&identity).ok()?)),
            );
        }
        let steps = match row["type"].as_str()? {
            "plan" => &row["entries"],
            "activity" if row["owner"].is_null() => &row["planEntries"],
            _ => return None,
        };
        let ordered: Vec<_> = steps
            .as_array()?
            .iter()
            .map(|step| (&step["content"], &step["priority"]))
            .collect();
        let identity = (
            self.position,
            &row["time"],
            &row["type"],
            &row["id"],
            ordered,
        );
        let bytes = serde_json::to_vec(&identity).ok()?;
        Some(URL_SAFE_NO_PAD.encode(Sha256::digest(bytes)))
    }
}

impl Thread {
    // Every edit replaces the item's revision. Hash only the ordered identities
    // so a review fits on a watch and never copies prompt or attachment bytes.
    pub(in crate::runtime) fn queue_revision(&self) -> Option<String> {
        if self.outbox.queue.is_empty() {
            return None;
        }
        let ordered: Vec<_> = self
            .outbox
            .queue
            .iter()
            .map(|item| (&item.id, &item.revision, &item.next_model))
            .collect();
        let bytes = serde_json::to_vec(&ordered).ok()?;
        Some(URL_SAFE_NO_PAD.encode(Sha256::digest(bytes)))
    }

    pub(in crate::runtime) async fn append_plan_comments(
        &mut self,
        store: &Store,
        expected: &str,
        comments: Vec<tuki_protocol::PlanComment>,
    ) -> Result<()> {
        const LIMIT: usize = 256;
        if self.meta.fields["archived"] == true || comments.is_empty() || comments.len() > LIMIT {
            return Err("Review between 1 and 256 comments on an active thread.".into());
        }
        let revision = self.outbox.plan_revision;
        let oldest = revision.saturating_sub(self.outbox.plan_receipts.len() as u32);
        let mut seen = std::collections::HashSet::new();
        let mut receipts = Vec::new();
        let mut fresh = Vec::new();
        let mut versions = std::collections::HashMap::new();
        for comment in comments {
            let id = comment.id;
            if !uuid::Uuid::parse_str(&id).is_ok_and(|key| key.to_string() == id)
                || !seen.insert(id.clone())
                || comment.feedback.trim().is_empty()
                || comment.feedback.len() > 32_000
                || comment.revision > revision
            {
                return Err("Invalid plan comment.".into());
            }
            let digest = URL_SAFE_NO_PAD.encode(Sha256::digest(comment.feedback.as_bytes()));
            if let Some((_, saved)) = self.outbox.plan_receipts.iter().find(|(key, _)| key == &id) {
                if *saved != digest {
                    return Err("This plan comment ID was already used.".into());
                }
                continue;
            }
            // Once a receipt could have expired, absence no longer proves a
            // write failed. Never replay an ambiguous operation.
            if comment.revision < oldest {
                return Err(tuki_protocol::WorkspaceErrorCode::PlanReviewExpired.into());
            }
            let valid = match comment.source {
                PlanCommentSource::Reviewed => true,
                PlanCommentSource::Pending { id } => self.chat.permissions.iter().any(|p| {
                    p.request_id == id
                        && p.owner.is_none()
                        && p.fields["type"] == "permission"
                        && p.fields["presentation"] == "markdown"
                }),
                PlanCommentSource::Current { position, version } => {
                    let current = versions.entry(position).or_insert_with(|| {
                        let rows = &self.entries[self.session_start()..];
                        let index = rows
                            .binary_search_by_key(&position, |row| row.position)
                            .ok()?;
                        rows[index].plan_version()
                    });

                    current.as_ref() == Some(&version)
                }
            };
            if !valid {
                return Err(tuki_protocol::WorkspaceErrorCode::PlanChanged.into());
            }
            receipts.push((id, digest));
            fresh.push(comment.feedback);
        }
        if fresh.is_empty() {
            return Ok(());
        }
        let next = revision
            .checked_add(receipts.len() as u32)
            .ok_or("Too many plan comments.")?;
        let mut updated = self.outbox.plan_receipts.clone();
        updated.extend(receipts);
        updated.drain(..updated.len().saturating_sub(LIMIT));
        let previous = std::mem::replace(&mut self.outbox.plan_receipts, updated);
        self.outbox.plan_revision = next;
        // Persist with the text without resending unchanged attachment bytes.
        self.saved_outbox = None;
        if let Err(error) = self
            .append_comments(store, expected, &fresh.join("\n\n"))
            .await
        {
            self.outbox.plan_receipts = previous;
            self.outbox.plan_revision = revision;
            return Err(error);
        }
        Ok(())
    }

    pub(in crate::runtime) async fn append_browser_feedback(
        &mut self,
        store: &Store,
        draft: &str,
        generation: u32,
        ids: &[String],
        feedback: &str,
        image: PromptImage,
    ) -> Result<()> {
        if generation != self.meta.draft_generation
            || !self.outbox.images.iter().map(|item| &item.id).eq(ids)
        {
            return Err("The draft changed. Check the message and attachments again.".into());
        }
        Self::check_attachments(&self.outbox.images, std::slice::from_ref(&image))?;
        if image.mime_type != "image/png"
            || !base64::engine::general_purpose::STANDARD
                .decode(&image.data)
                .is_ok_and(|bytes| bytes.starts_with(b"\x89PNG\r\n\x1a\n"))
        {
            return Err("Choose a PNG screenshot.".into());
        }
        // Commit both pieces with the existing comment save. Late edits based
        // on the old text must be recovered separately, never split the pair.
        self.outbox_mut().images.push(Attachment::from(image));
        self.meta.draft_generation = generation.wrapping_add(1);
        if let Err(error) = self.append_comments(store, draft, feedback).await {
            self.meta.draft_generation = generation;
            self.outbox_mut().images.pop();
            return Err(error);
        }
        Ok(())
    }

    pub(in crate::runtime) async fn append_comments(
        &mut self,
        store: &Store,
        expected: &str,
        feedback: &str,
    ) -> Result<()> {
        if self.meta.fields["archived"] == true || self.meta.draft != expected {
            return Err("The draft changed. Review the current thread and try again.".into());
        }
        let separator = if expected.is_empty() { "" } else { "\n\n" };
        if feedback.trim().is_empty() || expected.len() + separator.len() + feedback.len() > 32_000
        {
            return Err(tuki_protocol::WorkspaceErrorCode::CommentDraftLimit.into());
        }
        self.insert_draft_text(
            store,
            DraftInsertion {
                draft: expected.to_owned(),
                at: expected.encode_utf16().count() as u32,
                before: None,
            },
            &format!("{separator}{feedback}"),
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{Value, json, uuid};

    #[tokio::test]
    async fn failed_diff_append_preserves_the_existing_suggestion() -> Result<()> {
        struct Reject;
        impl crate::storage::Storage for Reject {
            fn app(
                &mut self,
                _: crate::storage::AppOperation,
            ) -> crate::storage::Result<crate::storage::AppResult> {
                unreachable!()
            }

            fn execute(&mut self, _: crate::storage::Operation) -> crate::storage::Result<Value> {
                Err("Write failed".into())
            }
        }
        let mut thread = Thread::new(
            json!({"id":"t","workspace":"project","provider":"claude","draft":"Original"}),
            vec![],
            json!({}),
        )?;
        thread.remember_layout(Some(vec![json!({"type":"text","text":"Original"})]));
        let original = thread.suggested_draft_id().unwrap().to_owned();
        let error = thread
            .append_comments(&Store::new(Reject), "Original", "Review the route")
            .await
            .unwrap_err();
        assert_eq!(error.to_string(), "Write failed");
        assert_eq!(thread.meta.draft, "Original");
        assert_eq!(thread.suggested_draft_id(), Some(original.as_str()));
        Ok(())
    }

    #[tokio::test]
    async fn expired_plan_receipts_cannot_replay_an_old_append() -> Result<()> {
        let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
            ":memory:",
        ))?);
        let mut thread = Thread::new(
            json!({"id":"t","workspace":"project","provider":"claude"}),
            vec![],
            Value::Null,
        )?;
        let note = |id| tuki_protocol::PlanComment {
            id,
            revision: 0,
            source: PlanCommentSource::Reviewed,
            feedback: "Same text".into(),
        };
        let first = uuid();
        thread
            .append_plan_comments(&store, "", vec![note(first.clone())])
            .await?;
        let next = (0..256).map(|_| note(uuid())).collect();
        thread
            .append_plan_comments(&store, "Same text", next)
            .await?;
        assert_eq!(thread.outbox.plan_receipts.len(), 256);
        let draft = thread.meta.draft.clone();
        let error = thread
            .append_plan_comments(&store, &draft, vec![note(first)])
            .await
            .unwrap_err();
        assert_eq!(
            error.downcast_ref::<tuki_protocol::WorkspaceErrorCode>(),
            Some(&tuki_protocol::WorkspaceErrorCode::PlanReviewExpired)
        );
        assert!(error.to_string().contains("expired"));
        assert_eq!(thread.meta.draft, draft);
        assert_eq!(thread.outbox.plan_revision, 257);
        assert!(json!(thread.outbox).get("plan_receipts").is_none());
        Ok(())
    }
}

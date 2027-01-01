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

enum Review {
    Plan,
    Diff { header: String },
}

struct ReviewComment {
    id: String,
    revision: u32,
    feedback: String,
    source: Option<PlanCommentSource>,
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

    pub(in crate::runtime) async fn append_diff_comments(
        &mut self,
        store: &Store,
        expected: &str,
        feedback: tuki_protocol::DiffFeedback,
    ) -> Result<()> {
        use tuki_protocol::DiffFeedback;
        match feedback {
            DiffFeedback::Text(text) => self.append_comments(store, expected, &text).await,
            DiffFeedback::Review {
                repository,
                comments,
            } => {
                let header = repository
                    .map(|name| format!("Repository: {name}\n\n"))
                    .unwrap_or_default();
                self.append_review(
                    store,
                    expected,
                    Review::Diff { header },
                    comments.into_iter().map(|comment| ReviewComment {
                        id: comment.id,
                        revision: comment.revision,
                        feedback: comment.feedback,
                        source: None,
                    }),
                )
                .await
            }
        }
    }

    pub(in crate::runtime) async fn append_plan_comments(
        &mut self,
        store: &Store,
        expected: &str,
        comments: Vec<tuki_protocol::PlanComment>,
    ) -> Result<()> {
        self.append_review(
            store,
            expected,
            Review::Plan,
            comments.into_iter().map(|comment| ReviewComment {
                id: comment.id,
                revision: comment.revision,
                feedback: comment.feedback,
                source: Some(comment.source),
            }),
        )
        .await
    }

    fn review_receipts(
        &mut self,
        review: &Review,
    ) -> (&mut u32, &mut std::collections::VecDeque<(String, String)>) {
        match review {
            Review::Plan => (
                &mut self.outbox.plan_revision,
                &mut self.outbox.plan_receipts,
            ),
            Review::Diff { .. } => (
                &mut self.outbox.diff_revision,
                &mut self.outbox.diff_receipts,
            ),
        }
    }

    async fn append_review(
        &mut self,
        store: &Store,
        expected: &str,
        review: Review,
        comments: impl ExactSizeIterator<Item = ReviewComment>,
    ) -> Result<()> {
        use tuki_protocol::WorkspaceErrorCode;
        const LIMIT: usize = 256;
        if self.meta.fields["archived"] == true || comments.len() == 0 || comments.len() > LIMIT {
            return Err("Review between 1 and 256 comments on an active thread.".into());
        }
        // Independent windows keep Git activity from expiring a plan review and vice versa.
        let (revision, saved, header, kind, expired) = match &review {
            Review::Plan => (
                self.outbox.plan_revision,
                &self.outbox.plan_receipts,
                "",
                "plan",
                WorkspaceErrorCode::PlanReviewExpired,
            ),
            Review::Diff { header } => (
                self.outbox.diff_revision,
                &self.outbox.diff_receipts,
                header.as_str(),
                "diff",
                WorkspaceErrorCode::DiffReviewExpired,
            ),
        };
        let oldest = revision.saturating_sub(saved.len() as u32);
        let prefix = Sha256::new().chain_update(header.as_bytes());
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
                return Err(format!("Invalid {kind} comment.").into());
            }
            let digest = URL_SAFE_NO_PAD.encode(
                prefix
                    .clone()
                    .chain_update(comment.feedback.as_bytes())
                    .finalize(),
            );
            if let Some((_, saved)) = saved.iter().find(|(key, _)| key == &id) {
                if *saved != digest {
                    return Err(format!("This {kind} comment ID was already used.").into());
                }
                continue;
            }
            // Once a receipt could have expired, absence no longer proves a
            // write failed. Never replay an ambiguous operation.
            if comment.revision < oldest {
                return Err(expired.into());
            }
            let valid = match comment.source {
                None | Some(PlanCommentSource::Reviewed) => true,
                Some(PlanCommentSource::Pending { id }) => self.chat.permissions.iter().any(|p| {
                    p.request_id == id
                        && p.owner.is_none()
                        && p.fields["type"] == "permission"
                        && p.fields["presentation"] == "markdown"
                }),
                Some(PlanCommentSource::Current { position, version }) => {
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
            .ok_or("Too many review comments.")?;
        let mut updated = saved.clone();
        updated.extend(receipts);
        updated.drain(..updated.len().saturating_sub(LIMIT));
        let (counter, ledger) = self.review_receipts(&review);
        let previous = std::mem::replace(ledger, updated);
        *counter = next;
        // Persist with the text without resending unchanged attachment bytes.
        self.saved_outbox = None;
        if let Err(error) = self
            .append_comments(store, expected, &(header.to_owned() + &fresh.join("\n\n")))
            .await
        {
            let (counter, ledger) = self.review_receipts(&review);
            *ledger = previous;
            *counter = revision;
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
        images: Vec<PromptImage>,
    ) -> Result<()> {
        if generation != self.meta.draft_generation
            || !self.outbox.images.iter().map(|item| &item.id).eq(ids)
        {
            return Err("The draft changed. Check the message and attachments again.".into());
        }
        Self::check_attachments(&self.outbox.images, &images)?;
        if images.is_empty()
            || images.iter().any(|image| {
                image.stored.is_some()
                    || image.mime_type != "image/png"
                    || !base64::engine::general_purpose::STANDARD
                        .decode(&image.data)
                        .is_ok_and(|bytes| bytes.starts_with(b"\x89PNG\r\n\x1a\n"))
            })
        {
            return Err("Choose a PNG screenshot.".into());
        }
        // Commit both pieces with the existing comment save. Late edits based
        // on the old text must be recovered separately, never split the pair.
        self.outbox_mut()
            .images
            .extend(images.into_iter().map(Attachment::from));
        self.meta.draft_generation = generation.wrapping_add(1);
        if let Err(error) = self.append_comments(store, draft, feedback).await {
            self.meta.draft_generation = generation;
            self.outbox_mut().images.truncate(ids.len());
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
            .append_diff_comments(
                &Store::new(Reject),
                "Original",
                tuki_protocol::DiffFeedback::Review {
                    repository: None,
                    comments: vec![tuki_protocol::DiffComment {
                        id: uuid(),
                        revision: 0,
                        feedback: "Review the route".into(),
                    }],
                },
            )
            .await
            .unwrap_err();
        assert_eq!(error.to_string(), "Write failed");
        assert_eq!(thread.meta.draft, "Original");
        assert!(thread.outbox.diff_receipts.is_empty());
        assert_eq!(thread.outbox.diff_revision, 0);
        assert_eq!(thread.suggested_draft_id(), Some(original.as_str()));
        Ok(())
    }

    #[tokio::test]
    async fn expired_diff_receipts_cannot_replay_an_old_append() -> Result<()> {
        let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
            ":memory:",
        ))?);
        let mut thread = Thread::new(
            json!({"id":"t","workspace":"project","provider":"claude"}),
            vec![],
            Value::Null,
        )?;
        let note = |id| tuki_protocol::DiffComment {
            id,
            revision: 0,
            feedback: "Keep it".into(),
        };
        let review = |comments| tuki_protocol::DiffFeedback::Review {
            repository: None,
            comments,
        };
        let first = uuid();
        thread
            .append_diff_comments(&store, "", review(vec![note(first.clone())]))
            .await?;
        thread
            .append_diff_comments(
                &store,
                "Keep it",
                review((0..256).map(|_| note(uuid())).collect()),
            )
            .await?;
        assert_eq!(thread.outbox.diff_receipts.len(), 256);
        assert_eq!(thread.outbox.plan_revision, 0);
        let draft = thread.meta.draft.clone();
        let error = thread
            .append_diff_comments(&store, &draft, review(vec![note(first)]))
            .await
            .unwrap_err();
        assert_eq!(
            error.downcast_ref::<tuki_protocol::WorkspaceErrorCode>(),
            Some(&tuki_protocol::WorkspaceErrorCode::DiffReviewExpired)
        );
        assert_eq!(thread.meta.draft, draft);
        assert_eq!(thread.outbox.diff_revision, 257);
        assert!(json!(thread.outbox).get("diff_receipts").is_none());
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

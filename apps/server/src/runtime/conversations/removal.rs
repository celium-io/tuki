//! Bind confirmation to the affected conversations and the warnings shown for this operation.
use super::history::Change;
use crate::runtime::{Data, Hub, Result, worktrees};
use crate::storage::BoardVersions;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use tuki_protocol::ThreadImpact;

impl Data {
    fn removal_inputs(
        &self,
        id: &str,
        archive: bool,
    ) -> Result<(ThreadImpact, Vec<String>, Sha256)> {
        let impact = self.thread_impact(id)?;
        let change = if archive {
            Change::Archive(true)
        } else {
            Change::Delete
        };
        let mut ids: Vec<_> = self.family(id, &change, false)?.into_iter().collect();
        ids.sort();
        let mut children: Vec<_> = self
            .threads
            .values()
            .filter(|t| t.meta.fields["parentId"] == id && t.meta.fields["sideChat"] != true)
            .map(|t| &t.meta.id)
            .collect();
        children.sort();
        let mut digest = Sha256::new();
        digest.update(serde_json::to_vec(&(id, archive, children, &impact))?);
        // Use the existing change counters. Never copy transcripts or image bytes into a review.
        for key in &ids {
            let t = &self.threads[key];
            let m = &t.meta;
            digest.update(serde_json::to_vec(&(
                (
                    key,
                    &m.workspace,
                    &m.provider,
                    &m.fields["title"],
                    &m.fields["parentId"],
                    &m.fields["archived"],
                    &t.archive_revision,
                ),
                (
                    t.turn,
                    t.transcript_revision,
                    t.entries.len(),
                    t.outbox_revision,
                    t.schedule_active(),
                    t.needs_attention(false),
                    &t.task_revision,
                ),
                (
                    &m.draft,
                    m.draft_generation,
                    m.draft_revision,
                    &m.draft_files,
                    &m.work,
                    &m.fields["organization"],
                    &m.fields["githubLinks"],
                ),
            ))?);
        }
        Ok((impact, ids, digest))
    }
}

impl Hub {
    pub(in crate::runtime) async fn removal_impact(
        &self,
        id: &str,
        archive: bool,
        restricted: bool,
    ) -> Result<(
        tokio::sync::MutexGuard<'_, Data>,
        ThreadImpact,
        BoardVersions,
    )> {
        let (mut impact, ids, mut digest, root, managed) = {
            let data = self.data.lock().await;
            let (impact, ids, digest) = data.removal_inputs(id, archive)?;
            let root = &data.threads[id].meta.workspace;
            (impact, ids, digest, root.clone(), data.is_worktree(root))
        };
        let original = digest.clone().finalize();
        if !restricted && (managed || worktrees::checkout_branch(&root, false).await.is_some()) {
            impact.checkout = Some(tuki_protocol::RetainedCheckout {
                dirty: worktrees::has_local_files(&root).await.ok(),
            });
        }
        let mut boards = BoardVersions::new();
        for key in ids {
            let (version, readers) = self.board_impact(&key).await?;
            boards.insert(key, version);
            if let Some(count) = readers {
                *impact.board_readers.get_or_insert(0) += count;
            }
        }
        let data = self.data.lock().await;
        // A concurrent archive is already the requested result. Return no authority
        // to mutate anything if a review crossed that transition.
        let archived = archive
            && data
                .threads
                .get(id)
                .is_some_and(|t| t.meta.fields["archived"] == true);
        if !archived {
            if data.removal_inputs(id, archive)?.2.finalize() != original {
                return Err("This thread changed. Close and review it again.".into());
            }
            digest.update(serde_json::to_vec(&(restricted, &impact, &boards))?);
            impact.review = Some(URL_SAFE_NO_PAD.encode(digest.finalize()));
        }
        if restricted {
            // A workspace phone can archive but cannot inspect tasks, checkouts or board grants.
            impact.tasks = 0;
            impact.unfinished = 0;
            impact.remote_tasks = 0;
            impact.board_readers = None;
        }
        Ok((data, impact, boards))
    }
}

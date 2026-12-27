//! Local evidence belongs to one trusted launch and one thread link. It never
//! contributes to the hosted status or the GitHub write path.
use super::CHANGED;
use crate::runtime::{Arc, Data, Hub, Result, Store, github, now, terminal, uuid, workspace};
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use tokio::sync::oneshot;
use tuki_protocol::{CheckoutState, GithubKind, LocalCheck, VerificationExit, VerificationTarget};

pub(super) struct Check {
    thread: String,
    pub(super) root: String,
    record: LocalCheck,
    stamp: Option<[u8; 32]>,
}

// Capture tracked file timestamps too. A formatter can rewrite and restore a
// file before exit, leaving a clean Git status at both ends. Never store paths.
async fn stamp(path: &Path) -> Option<[u8; 32]> {
    use sha2::{Digest, Sha256};
    let top = workspace::git(path, &["rev-parse", "--show-toplevel"])
        .await
        .ok()?;
    let path = Path::new(top.trim_end_matches(['\r', '\n']));
    let files = workspace::git(path, &["ls-files", "-z", "-v", "--cached"])
        .await
        .ok()?;
    let root = path.to_owned();
    tokio::task::spawn_blocking(move || {
        let mut hash = Sha256::new();
        for name in files.split_terminator('\0') {
            // Lowercase flags and S can hide edits from status.
            let name = name.strip_prefix("H ")?;
            let meta = std::fs::symlink_metadata(root.join(name)).ok()?;
            hash.update(name.as_bytes());
            hash.update([0]);
            hash.update(
                meta.modified()
                    .ok()?
                    .duration_since(std::time::UNIX_EPOCH)
                    .ok()?
                    .as_nanos()
                    .to_le_bytes(),
            );
        }
        Some(hash.finalize().into())
    })
    .await
    .ok()
    .flatten()
}

async fn snapshot(root: &str) -> (Option<String>, CheckoutState, Option<[u8; 32]>) {
    let path = Path::new(root);
    let git = workspace::git;
    let commit = git(path, &["rev-parse", "--verify", "HEAD^{commit}"])
        .await
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()));
    let status = git(
        path,
        &[
            "status",
            "--porcelain=v1",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )
    .await;
    let state = match status {
        Ok(s) if !s.is_empty() => CheckoutState::Modified,
        Ok(_) if commit.is_some() => CheckoutState::Clean,
        _ => CheckoutState::Unknown,
    };
    let files = stamp(path).await;
    (commit, state, files)
}

pub(super) async fn prepare(
    root: &str,
    thread: &str,
    action: &str,
    target: &VerificationTarget,
) -> Result<Check> {
    if [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
    ]
    .iter()
    .any(|name| std::env::var_os(name).is_some())
    {
        return Err("Remove Git checkout overrides before recording a local result.".into());
    }
    let (commit, checkout, stamp) = snapshot(root).await;
    let repo = github::origin(root).await?;
    Ok(Check {
        thread: thread.to_owned(),
        root: root.to_owned(),
        record: LocalCheck {
            id: uuid(),
            link_revision: target.link_revision.clone(),
            repo,
            action_id: action.to_owned(),
            scope: target.scope,
            commit,
            checkout,
            exit: VerificationExit::Unconfirmed,
            started_at: now(),
        },
        stamp,
    })
}

impl Check {
    pub(super) fn validate(&self, data: &Data) -> Result<()> {
        let thread = data.threads.get(&self.thread).ok_or(CHANGED)?;
        if !github::links(thread)?.iter().any(|link| {
            link.kind == GithubKind::Pull
                && link.tracked_id.is_none()
                && link.revision == self.record.link_revision
                && link.repo == self.record.repo
        }) {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    pub(super) async fn begin(&self, data: &mut Data, store: &Store) -> Result<()> {
        let thread = data.thread(&self.thread)?;
        let previous = thread.meta.local_checks.clone();
        thread.meta.local_checks.insert(0, self.record.clone());
        thread.meta.local_checks.truncate(64);
        if let Err(error) = thread.save(store).await {
            thread.meta.local_checks = previous;
            return Err(error);
        }
        Ok(())
    }

    pub(super) fn observe(self, hub: &Arc<Hub>, run: &mut terminal::Run) {
        let interrupted = Arc::new(AtomicBool::new(false));
        run.terminal.verification_interrupted = Some(interrupted.clone());
        let (send, exit) = oneshot::channel();
        let process = std::mem::replace(&mut run.exit, exit);
        let weak = Arc::downgrade(hub);
        tokio::spawn(async move {
            let code = process.await.unwrap_or(-1);
            let exit = match code {
                _ if interrupted.load(Ordering::Acquire) => VerificationExit::Interrupted,
                -1 => VerificationExit::Unconfirmed,
                0 => VerificationExit::Passed,
                _ => VerificationExit::Failed,
            };
            if let Some(hub) = weak.upgrade() {
                self.finish(&hub, exit).await;
            }
            let _ = send.send(code);
        });
    }

    async fn finish(self, hub: &Hub, exit: VerificationExit) {
        let (commit, state, stamp) = snapshot(&self.root).await;
        let origin = github::origin(&self.root).await;
        let checkout = if origin.as_ref().ok() != Some(&self.record.repo)
            || commit != self.record.commit
            || state != self.record.checkout
            || stamp != self.stamp
        {
            CheckoutState::Changed
        } else if stamp.is_none() && state == CheckoutState::Clean {
            CheckoutState::Unknown
        } else {
            state
        };
        let mut data = hub.data.lock().await;
        let Some(thread) = data.threads.get_mut(&self.thread) else {
            return;
        };
        // Watch changes preserve the record ID. Unlink and eviction remove it.
        let Some(index) = thread
            .meta
            .local_checks
            .iter()
            .position(|c| c.id == self.record.id)
        else {
            return;
        };
        let record = &mut thread.meta.local_checks[index];
        let previous = record.clone();
        record.checkout = checkout;
        record.exit = exit;
        if thread.save(&hub.store).await.is_err() {
            thread.meta.local_checks[index] = previous;
        }
    }
}

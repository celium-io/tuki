use super::super::{check_workspace, files, git_lock, repository};
use super::{
    Hub, MAX_FILES, Pair, Result, STALE, START, Viewer, comparison, eligible, git, identity, index,
    read, storage, uuid,
};
use std::io::Write;
use std::{fs, path::Path};
use tokio::sync::Mutex;
use tuki_protocol::RestoreReview;
use tuki_protocol::{CheckpointAction, CheckpointReply};

pub(in crate::runtime::workspace) struct Review {
    token: String,
    turn: String,
    connection: std::sync::Weak<()>,
    paths: Vec<String>,
    undo: bool,
    pending: Vec<String>,
    shown: usize,
}

impl Review {
    fn page(&mut self, pairs: &[Pair]) -> RestoreReview {
        let mut bytes = 0;
        let mut files = vec![];
        for pair in pairs
            .iter()
            .filter(|p| self.pending.binary_search(&p.path).is_ok())
        {
            let size = pair
                .before
                .iter()
                .chain(&pair.after)
                .map(|f| f.bytes.len())
                .sum::<usize>();
            if files.len() == 24 || bytes + size > 2 * super::LIMIT {
                break;
            }
            bytes += size;
            files.push(comparison(pair, !self.undo));
        }
        self.shown += files.len();
        self.token = uuid();
        RestoreReview {
            preview: self.token.clone(),
            files,
            remaining: (self.pending.len() - self.shown) as u32,
        }
    }

    fn owns(&self, viewer: &Viewer, token: &str, id: &str) -> bool {
        self.token == token
            && self.turn == id
            && self
                .connection
                .ptr_eq(&std::sync::Arc::downgrade(&viewer.connection))
    }
}

async fn check_idle(hub: &Hub, key: &storage::Key, undo: bool) -> Result<()> {
    let busy = {
        let data = hub.data.lock().await;
        let owner = data.threads.get(&key.thread).ok_or(STALE)?;
        if owner.meta.fields["archived"] == true
            || !undo
                && owner
                    .entries
                    .iter()
                    .rev()
                    .find(|e| {
                        e.fields["turnBoundary"] == true || e.fields["turnChanges"].is_object()
                    })
                    .and_then(|e| e.fields["turnChanges"]["id"].as_str())
                    != Some(key.id.as_str())
        {
            return Err(STALE.into());
        }
        data.threads
            .values()
            .filter(|t| t.schedule_active() || t.has_active_task())
            .flat_map(|t| {
                std::iter::once(t.meta.workspace.clone())
                    .chain(t.setup_directories().map(String::from))
            })
            .collect::<Vec<_>>()
    };
    for path in busy {
        let Ok(other) = tokio::fs::canonicalize(path).await else {
            continue;
        };
        if other.starts_with(&key.root) || key.root.starts_with(other) {
            return Err("Wait for conversations using this folder to finish.".into());
        }
    }
    Ok(())
}

fn validate(root: &Path, pairs: &[Pair], undo: bool, recovering: bool) -> Result<Vec<String>> {
    let mut pending = Vec::new();
    for pair in pairs {
        let current = read(root, &pair.path).map_err(|_| STALE)?;
        let (expected, target) = if undo {
            (&pair.before, &pair.after)
        } else {
            (&pair.after, &pair.before)
        };
        if recovering && current == *target {
            continue;
        }
        if current != *expected
            || current.as_ref().is_some_and(|_| {
                fs::metadata(root.join(&pair.path)).is_ok_and(|m| m.permissions().readonly())
            })
        {
            return Err(STALE.into());
        }
        pending.push(pair.path.clone());
    }
    Ok(pending)
}

fn publish(root: &Path, pair: &Pair, undo: bool) -> Result<()> {
    let (expected, target) = if undo {
        (&pair.before, &pair.after)
    } else {
        (&pair.after, &pair.before)
    };
    let path = files::location(root, &pair.path)?;
    let verify = || -> Result<()> {
        if read(root, &pair.path)? != *expected {
            return Err(STALE.into());
        }
        Ok(())
    };
    verify()?;
    let Some(file) = target else {
        fs::remove_file(path)?;
        return Ok(());
    };
    let parent = path.parent().ok_or(STALE)?;
    if !parent.exists() {
        let mut dir = root.to_path_buf();
        for part in parent.strip_prefix(root)? {
            dir.push(part);
            if !dir.try_exists()? {
                fs::create_dir(&dir)?;
            }
            if dir.canonicalize()? != dir {
                return Err(STALE.into());
            }
        }
    }
    let temp = parent.join(format!(".{}.partial", uuid()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut writer = options.open(&temp)?;
    let result = (|| -> Result<()> {
        writer.write_all(&file.bytes)?;
        #[cfg(unix)]
        writer.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(
            file.mode & 0o777,
        ))?;
        writer.sync_all()?;
        drop(writer);
        verify()?;
        if expected.is_none() {
            // Publish without replacing a file created since the preview.
            fs::hard_link(&temp, &path)?;
            fs::remove_file(&temp)?;
        } else {
            fs::rename(&temp, &path)?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub(super) async fn run(
    hub: &Hub,
    viewer: &mut Viewer,
    project: &str,
    key: storage::Key,
    action: CheckpointAction,
    review: &Mutex<Option<Review>>,
) -> Result<CheckpointReply> {
    let root = &key.root;
    let _git = git_lock(root).await?;
    let mut review = review.lock().await;
    let applying = matches!(action, CheckpointAction::ApplyFiles { .. });
    let (mut paths, undo, prior) = match action {
        CheckpointAction::ReviewFiles { paths, undo, .. } => (paths, undo, None),
        CheckpointAction::NextFiles { preview, .. } => {
            let current = review
                .as_mut()
                .filter(|r| r.owns(viewer, &preview, &key.id) && r.shown < r.pending.len())
                .ok_or(STALE)?;
            let paths = current
                .pending
                .iter()
                .skip(current.shown)
                .take(24)
                .cloned()
                .collect();
            let (_, pairs) = storage::load(key, paths).await?;
            return Ok(CheckpointReply::NextFiles(current.page(&pairs)));
        }
        CheckpointAction::ApplyFiles { preview, .. } => {
            let prior = review
                .as_ref()
                .filter(|r| r.owns(viewer, &preview, &key.id) && r.shown == r.pending.len())
                .ok_or(STALE)?;
            (prior.paths.clone(), prior.undo, Some(prior.pending.clone()))
        }
        _ => unreachable!(),
    };
    paths.sort();
    if paths.is_empty()
        || paths.len() > MAX_FILES
        || paths.windows(2).any(|w| w[0] == w[1])
        || paths.iter().any(|p| !eligible(p))
    {
        return Err(STALE.into());
    }
    let state = storage::list(key.clone()).await?;
    if undo && paths != state.undo || !undo && state.interrupted {
        return Err(STALE.into());
    }
    let (checkout, pairs) = storage::load(key.clone(), paths.clone()).await?;
    let mut locks = vec![];
    for path in &paths {
        locks.push(repository::lock_path(root.join(path)).await);
    }
    let mut names = paths.join("\0");
    names.push('\0');
    let (head, staged, ignored, op) = tokio::try_join!(
        identity(root),
        index(root),
        git::execute(
            root,
            &["check-ignore", "--no-index", "-z", "--stdin"],
            Some(names.as_bytes()),
            false
        ),
        repository::conflicts::operation(root)
    )?;
    // Restoring a removed ignore rule can hide a file the turn created.
    // Only undo may recreate that absent file, alongside the journaled
    // rule. validate() still requires exact bytes or confirmed absence.
    let blocked = ignored.split_terminator('\0').any(|name| {
        !undo
            || !pairs.iter().any(|p| p.path == name && p.before.is_none())
            || !Path::new(name).ancestors().skip(1).any(|dir| {
                let rule = dir.join(".gitignore");
                rule.to_str()
                    .is_some_and(|s| paths.binary_search(&s.replace('\\', "/")).is_ok())
            })
    });
    if blocked
        || head != checkout
        || op.is_some()
        || pairs
            .iter()
            .any(|p| staged.get(&p.path).map_or("", String::as_str) != p.index)
    {
        return Err(STALE.into());
    }
    let dir = root.clone();
    let (pairs, pending) = tokio::task::spawn_blocking(move || -> Result<_> {
        let pending = validate(&dir, &pairs, undo, state.interrupted)?;
        Ok((pairs, pending))
    })
    .await??;
    let _gate = if applying {
        Some(START.write().await)
    } else {
        None
    };
    check_idle(hub, &key, undo).await?;
    check_workspace(hub, &key.thread, project, root).await?;
    if tokio::fs::canonicalize(project).await? != *root {
        return Err(STALE.into());
    }
    viewer.check_connected()?;
    if !applying {
        let mut current = Review {
            token: String::new(),
            shown: 0,
            turn: key.id,
            connection: std::sync::Arc::downgrade(&viewer.connection),
            paths,
            undo,
            pending,
        };
        let page = current.page(&pairs);
        *review = Some(current);
        return Ok(CheckpointReply::ReviewFiles(page));
    }
    if prior.as_ref() != Some(&pending) {
        return Err(STALE.into());
    }
    *review = None;
    storage::journal(key.clone(), paths.clone(), true).await?;
    let dir = root.clone();
    let wrote = tokio::task::spawn_blocking(move || -> Result<()> {
        // A disconnected viewer can cancel the async waiter while this
        // blocking job continues. Keep all exclusion guards with the writes.
        let _guards = (locks, _gate, _git);
        for pair in &pairs {
            if pending.binary_search(&pair.path).is_ok() {
                publish(&dir, pair, undo)?;
            }
        }
        Ok(())
    })
    .await?;
    hub.data
        .lock()
        .await
        .git_revisions
        .insert(project.to_owned(), uuid());
    hub.notify();
    wrote.map_err(|_| "Restore interrupted. Review Undo restore to recover the saved files.")?;
    storage::journal(key, if undo { vec![] } else { paths }, false).await?;
    Ok(CheckpointReply::ApplyFiles(()))
}

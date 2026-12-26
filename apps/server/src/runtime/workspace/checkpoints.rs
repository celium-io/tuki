//! Undo only a confirmed host file write. Never infer ownership from a Git diff.
//! Contents stay in the thread's live memory and out of viewer snapshots and backups.
use super::{
    Arc, Hub, Mutex, Path, PathBuf, Result, Value, Viewer, check_workspace, document, git,
    git_lock, project_context, relative, repository, uuid,
};
use agent_client_protocol::v1::schema::WriteTextFileRequest;
use std::{
    collections::VecDeque,
    io::{self, Read},
};
use tuki_protocol::{CheckpointAction, CheckpointPreview, CodeCheckpoint};

const LIMIT: usize = 64 * 1024;
const STALE: &str = "The file or checkout changed. Review the current changes before continuing.";

#[derive(Clone, Default)]
pub(crate) struct Checkpoints(Arc<Mutex<VecDeque<Arc<Edit>>>>);

struct Edit {
    id: String,
    preview: String,
    root: PathBuf,
    path: String,
    checkout: (String, String),
    before: String,
    after: String,
}

// Include branch, commit and staged file identity. A staged or switched file
// with identical working bytes must not silently accept an old restore.
async fn checkout(root: &Path, path: &str) -> Result<(String, String)> {
    let args = ["ls-files", "--stage", "-z", "--error-unmatch", "--", path];
    let (head, index) = tokio::try_join!(
        git(
            root,
            &[
                "rev-parse",
                "--absolute-git-dir",
                "HEAD",
                "--abbrev-ref",
                "HEAD"
            ]
        ),
        git(root, &args),
    )?;
    let (entry, name) = index.split_once('\t').ok_or(STALE)?;
    if !entry.starts_with("100") || !entry.ends_with(" 0") || name.strip_suffix('\0') != Some(path)
    {
        return Err(STALE.into());
    }
    Ok((head, index))
}

async fn contents(root: &Path, path: &str) -> Result<String> {
    let target = root.join(relative(path)?);
    if tokio::fs::canonicalize(&target).await? != target {
        return Err(STALE.into());
    }
    tokio::task::spawn_blocking(move || {
        let file = project_context::regular(&target)?.ok_or(STALE)?;
        let mut text = String::new();
        file.take(LIMIT as u64 + 1).read_to_string(&mut text)?;
        if text.len() > LIMIT || text.contains('\0') {
            return Err(STALE.into());
        }
        Ok(text)
    })
    .await?
}

impl Checkpoints {
    pub(crate) async fn write(
        &self,
        root: PathBuf,
        request: WriteTextFileRequest,
    ) -> io::Result<()> {
        let path = request
            .path
            .strip_prefix(&root)
            .ok()
            .and_then(Path::to_str)
            .map(|p| p.replace(std::path::MAIN_SEPARATOR, "/"));
        if let Some(path) = path
            && request.content.len() <= LIMIT
            && !request.content.contains('\0')
            && let Ok(root) = tokio::fs::canonicalize(&root).await
            && let Ok(before) = contents(&root, &path).await
            && before != request.content
            && let Ok(_git) = git_lock(&root).await
            && let Ok(checkout) = checkout(&root, &path).await
        {
            let guard = repository::lock_path(root.join(&path)).await;
            document::replace(
                root.clone(),
                path.clone(),
                before.clone(),
                request.content.clone(),
                guard,
                None,
            )
            .await
            .map_err(|_| io::Error::other("Could not replace the reviewed file."))?;
            let mut edits = self.0.lock().await;
            edits.retain(|e| e.root != root || e.path != path);
            edits.push_front(Arc::new(Edit {
                id: uuid(),
                preview: uuid(),
                root,
                path,
                checkout,
                before,
                after: request.content,
            }));
            edits.truncate(8);
            return Ok(());
        }
        // New, untracked and large files retain the ordinary ACP write behavior.
        tokio::task::spawn_blocking(move || crate::host::write(&root, &request))
            .await
            .map_err(io::Error::other)?
    }
}

pub(in crate::runtime) async fn command(
    hub: &Hub,
    viewer: &mut Viewer,
    id: &str,
    project: String,
    action: CheckpointAction,
) -> Result<Value> {
    let checkpoints = {
        let data = hub.data.lock().await;
        data.check(&project)?;
        if id != viewer.selected || data.project_owner(id)? != project {
            return Err("Select this project's conversation first.".into());
        }
        data.threads.get(id).ok_or(STALE)?.checkpoints.clone()
    };
    let root = tokio::fs::canonicalize(&project).await?;
    check_workspace(hub, id, &project, &root).await?;
    let (id, preview) = match action {
        CheckpointAction::List => {
            let items = checkpoints
                .0
                .lock()
                .await
                .iter()
                .filter(|e| e.root == root)
                .map(|e| CodeCheckpoint {
                    id: e.id.clone(),
                    path: e.path.clone(),
                })
                .collect::<Vec<_>>();
            return Ok(serde_json::to_value(items)?);
        }
        CheckpointAction::Preview { id } => (id, None),
        CheckpointAction::Restore { id, preview } => (id, Some(preview)),
    };
    let _git = git_lock(&root).await?;
    let edit = checkpoints
        .0
        .lock()
        .await
        .iter()
        .find(|e| e.id == id && e.root == root)
        .cloned()
        .ok_or(STALE)?;
    // Keep both locks through publication. Never resolve the target again from a
    // project alias after checking its repository and index.
    let guard = repository::lock_path(root.join(&edit.path)).await;
    if checkout(&root, &edit.path).await.map_err(|_| STALE)? != edit.checkout
        || contents(&root, &edit.path).await.map_err(|_| STALE)? != edit.after
        || tokio::fs::canonicalize(&project).await.map_err(|_| STALE)? != root
    {
        return Err(STALE.into());
    }
    check_workspace(hub, &viewer.selected, &project, &root).await?;
    viewer.check_connected()?;
    let Some(preview) = preview else {
        return Ok(serde_json::to_value(CheckpointPreview {
            preview: edit.preview.clone(),
            current: edit.after.clone(),
            restored: edit.before.clone(),
        })?);
    };
    if preview != edit.preview {
        return Err("Preview this checkpoint before restoring.".into());
    }
    document::replace(
        root,
        edit.path.clone(),
        edit.after.clone(),
        edit.before.clone(),
        guard,
        None,
    )
    .await?;
    checkpoints.0.lock().await.retain(|e| e.id != id);
    Ok(Value::Null)
}

//! Undo only a confirmed host file write. Never infer ownership from a Git diff.
//! Contents stay in the thread's live memory and out of viewer snapshots and backups.
use super::{
    Arc, Hub, Mutex, Path, PathBuf, Result, Viewer, check_workspace, document, git, git_lock,
    project_context, relative, repository, uuid,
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
pub(crate) struct Checkpoints(
    Arc<Mutex<VecDeque<Arc<Edit>>>>,
    Arc<Mutex<Option<super::turns::Review>>>,
);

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

pub(crate) struct WriteReview {
    root: PathBuf,
    path: String,
    before: Option<String>,
}

// Compare the reviewed bytes, not the rendered diff. Keep an unterminated
// last line distinct so a missing final newline cannot look like a conversion.
fn lines(mut text: &str) -> impl Iterator<Item = (&str, &str)> {
    std::iter::from_fn(move || {
        if text.is_empty() {
            return None;
        }
        let Some(end) = text.find(['\r', '\n']) else {
            return Some((std::mem::take(&mut text), ""));
        };
        let (line, rest) = text.split_at(end);
        let (ending, next) = rest.split_at(if rest.starts_with("\r\n") { 2 } else { 1 });
        text = next;
        Some((line, ending))
    })
}

pub(super) fn line_ending_change(before: &str, after: &str) -> Option<String> {
    fn style(text: &str) -> Option<&'static str> {
        let mut endings = lines(text)
            .map(|(_, end)| end)
            .filter(|end| !end.is_empty());
        let first = endings.next()?;
        if endings.any(|end| end != first) {
            return Some("mixed");
        }
        Some(match first {
            "\r\n" => "CRLF",
            "\r" => "CR",
            _ => "LF",
        })
    }
    if !before.contains('\r') && !after.contains('\r') {
        return None;
    }
    let from = style(before)?;
    let to = style(after)?;
    if from == to {
        return (from == "mixed"
            && lines(before)
                .map(|(_, e)| e)
                .ne(lines(after).map(|(_, e)| e)))
        .then(|| "Mixed line endings changed".to_owned());
    }
    fn content<'a>((line, end): (&'a str, &str)) -> (&'a str, bool) {
        (line, end.is_empty())
    }
    let only = if lines(before).map(content).eq(lines(after).map(content)) {
        " only"
    } else {
        ""
    };
    Some(format!("Line endings{only} · {from} → {to}"))
}

impl WriteReview {
    // Bind the decision to the original directory and exact bytes. Never follow
    // a link to produce a preview or fall back to truncation after a stale save.
    pub(crate) fn prepare(
        project: &Path,
        workspace: &Path,
        request: &WriteTextFileRequest,
    ) -> std::result::Result<(Self, String), &'static str> {
        // Both the agent and the transcript receive this reason. Never forward
        // operating system errors, path components or the proposed contents.
        const PATH: &str = "Choose a file path inside the project.";
        const LARGE: &str = "File reviews are limited to 2 MiB.";
        const BINARY: &str = "Files containing null bytes cannot be reviewed as text.";
        let root = project
            .canonicalize()
            .map_err(|_| "The project folder is unavailable.")?;
        let path = request
            .path
            .strip_prefix(project)
            .map_err(|_| PATH)?
            .to_str()
            .ok_or(PATH)?
            .replace(std::path::MAIN_SEPARATOR, "/");
        // The allowed root may be a child working directory or an additional
        // project. Only shorten paths relative to the visible workspace.
        let display = match request.path.strip_prefix(workspace) {
            Ok(local) => local
                .to_str()
                .ok_or(PATH)?
                .replace(std::path::MAIN_SEPARATOR, "/"),
            Err(_) => request.path.to_str().ok_or(PATH)?.to_owned(),
        };
        if path.is_empty() || display.chars().any(char::is_control) {
            return Err(PATH);
        }
        if request.content.len() > super::LIMIT {
            return Err(LARGE);
        }
        if request.content.contains('\0') {
            return Err(BINARY);
        }
        let target = root.join(relative(&path).map_err(|_| PATH)?);
        let parent = target.parent().ok_or(PATH)?;
        let actual = parent.canonicalize().map_err(|e| match e.kind() {
            io::ErrorKind::NotFound => "The parent folder does not exist.",
            _ => "The parent folder is unavailable.",
        })?;
        if actual != parent {
            return Err("The parent folder is reached through a link.");
        }
        let before = if let Some(file) = project_context::regular(&target)
            .map_err(|_| "Choose a readable regular file without links.")?
        {
            let mut bytes = Vec::new();
            file.take(super::LIMIT as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| "The existing file could not be read.")?;
            if bytes.len() > super::LIMIT {
                return Err(LARGE);
            }
            if bytes.contains(&0) {
                return Err(BINARY);
            }
            Some(String::from_utf8(bytes).map_err(|_| "The existing file is not UTF-8 text.")?)
        } else {
            None
        };
        let label = if before.is_some() {
            "Replace"
        } else {
            "Create"
        };
        let patch = similar::TextDiff::configure()
            .timeout(std::time::Duration::from_millis(50))
            .diff_lines(
                before.as_deref().unwrap_or_default(),
                request.content.as_str(),
            )
            .unified_diff()
            .to_string();
        let detail = if patch.is_empty() {
            let status = if before.is_some() {
                "No changes."
            } else {
                "Empty file."
            };
            format!("{label} {display}\n{status}")
        } else if let Some(change) = before
            .as_deref()
            .and_then(|text| line_ending_change(text, &request.content))
        {
            format!("{label} {display}\n{change}\n{patch}")
        } else {
            format!("{label} {display}\n{patch}")
        };
        Ok((Self { root, path, before }, detail))
    }
}

impl Checkpoints {
    pub(crate) async fn write(
        &self,
        project: PathBuf,
        request: WriteTextFileRequest,
        review: WriteReview,
    ) -> io::Result<()> {
        let WriteReview { root, path, before } = review;
        let target = root.join(&path);
        let eligible = before
            .as_ref()
            .is_some_and(|old| old.len() <= LIMIT && old != &request.content)
            && request.content.len() <= LIMIT;
        let git = if eligible {
            git_lock(&root).await.ok()
        } else {
            None
        };
        let guard = repository::lock_path(target.clone()).await;
        if tokio::fs::canonicalize(&project).await? != root {
            return Err(io::Error::other(STALE));
        }
        let Some(before) = before else {
            let parent = target.parent().ok_or_else(|| io::Error::other(STALE))?;
            if tokio::fs::canonicalize(parent).await? != parent {
                return Err(io::Error::other(STALE));
            }
            use tokio::io::AsyncWriteExt;
            let mut file = tokio::fs::File::create_new(target).await?;
            file.write_all(request.content.as_bytes()).await?;
            return file.flush().await;
        };
        let identity = if git.is_some() {
            checkout(&root, &path).await.ok()
        } else {
            None
        };
        document::replace(
            root.clone(),
            path.clone(),
            before.clone(),
            request.content.clone(),
            guard,
            None,
        )
        .await
        .map_err(|_| io::Error::other(STALE))?;
        if let Some(checkout) = identity {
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
        }
        Ok(())
    }
}

pub(in crate::runtime) async fn command(
    hub: &Hub,
    viewer: &mut Viewer,
    id: &str,
    project: String,
    action: CheckpointAction,
) -> Result<tuki_protocol::CheckpointReply> {
    use tuki_protocol::CheckpointReply;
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
            return Ok(CheckpointReply::List(items));
        }
        CheckpointAction::Preview { id } => (id, None),
        CheckpointAction::Restore { id, preview } => (id, Some(preview)),
        other => {
            return super::turns::command(hub, viewer, id, project, root, other, &checkpoints.1)
                .await;
        }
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
        return Ok(CheckpointReply::Preview(CheckpointPreview {
            preview: edit.preview.clone(),
            current: edit.after.clone(),
            restored: edit.before.clone(),
            line_endings: line_ending_change(&edit.after, &edit.before),
        }));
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
    Ok(CheckpointReply::Restore(()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguish_conversions_from_other_edits() {
        for (before, after, summary) in [
            ("a\r\nb\r\n", "a\nb\n", "Line endings only · CRLF → LF"),
            ("a\nb", "a\r\nb", "Line endings only · LF → CRLF"),
            ("a\rb\r", "a\nb\n", "Line endings only · CR → LF"),
            ("a\r\nb\n", "a\nb\n", "Line endings only · mixed → LF"),
            ("a\nb\r\n", "a\r\nb\n", "Mixed line endings changed"),
            ("a\r\nb\r\n", "a\nb", "Line endings · CRLF → LF"),
            ("a\r\nb\r\n", "a\nc\n", "Line endings · CRLF → LF"),
        ] {
            assert_eq!(line_ending_change(before, after).as_deref(), Some(summary));
        }
        for (before, after) in [
            ("a\n", "b\n"),
            ("a\r\n", "b\r\n"),
            ("a\r\nb\n", "a\r\nc\n"),
            ("", "a\r\n"),
            ("a\r\n", "a\r\n"),
        ] {
            assert_eq!(line_ending_change(before, after), None);
        }
    }

    #[test]
    fn approvals_distinguish_files_in_different_roots() {
        let dir = std::env::temp_dir().join(uuid());
        let primary = dir.join("garden");
        let other = dir.join("orchard");
        let child = primary.join("maps");
        std::fs::create_dir_all(&child).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let detail = |root: &Path| {
            let request = WriteTextFileRequest::new("test", root.join("routes.txt"), "Lake");
            WriteReview::prepare(root, &primary, &request).unwrap().1
        };
        let main = detail(&primary);
        let additional = detail(&other);
        let nested = detail(&child);
        std::fs::remove_dir_all(dir).unwrap();
        assert!(main.starts_with("Create routes.txt\n"));
        assert!(
            additional.starts_with(&format!("Create {}\n", other.join("routes.txt").display()))
        );
        assert!(nested.starts_with("Create maps/routes.txt\n"));
    }

    #[test]
    fn unsafe_file_reviews_explain_the_limit_without_echoing_contents() {
        let root = std::env::temp_dir().join(uuid());
        std::fs::create_dir(&root).unwrap();
        let file = root.join("notes.txt");
        for (content, reason) in [
            ("private\0text".to_owned(), "null bytes"),
            ("x".repeat(super::super::LIMIT + 1), "2 MiB"),
        ] {
            let check = |text: &str| {
                let request = WriteTextFileRequest::new("test", file.clone(), text.to_owned());
                let error = WriteReview::prepare(&root, &root, &request).err().unwrap();
                assert!(error.contains(reason));
                assert!(!error.contains("private"));
            };
            check(&content);
            std::fs::write(&file, content).unwrap();
            check("safe");
            std::fs::remove_file(&file).unwrap();
        }
        std::fs::remove_dir(root).unwrap();
    }

    #[tokio::test]
    async fn new_and_untracked_writes_require_the_reviewed_state() {
        let root = std::env::temp_dir().join(uuid());
        std::fs::create_dir(&root).unwrap();
        let target = root.join("routes.txt");
        let changes = Checkpoints::default();
        let request = || WriteTextFileRequest::new("test", target.clone(), "Garden\n");
        let prepare = || WriteReview::prepare(&root, &root, &request()).unwrap();
        let (missing, detail) = prepare();
        assert!(detail.starts_with("Create routes.txt\n"));
        std::fs::write(&target, "Lake\n").unwrap();
        assert!(
            changes
                .write(root.clone(), request(), missing)
                .await
                .is_err()
        );
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "Lake\n");
        let (existing, detail) = prepare();
        assert!(detail.contains("-Lake\n+Garden"));
        std::fs::write(&target, "Park\n").unwrap();
        assert!(
            changes
                .write(root.clone(), request(), existing)
                .await
                .is_err()
        );
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "Park\n");
        changes
            .write(root.clone(), request(), prepare().0)
            .await
            .unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "Garden\n");
        std::fs::remove_file(&target).unwrap();
        changes
            .write(root.clone(), request(), prepare().0)
            .await
            .unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "Garden\n");
        assert!(changes.0.lock().await.is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }
}

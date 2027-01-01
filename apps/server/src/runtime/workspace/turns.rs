//! Private turn comparisons. Only the changed pairs survive the second scan.
//! No Git object, worktree metadata or repository-local backup is created.
use super::{Hub, LIMIT, Result, Viewer, git, project_context, relative, uuid};
use crate::runtime::{agent_tools, unifier};

use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
    path::{Path, PathBuf},
};
use tokio::sync::Mutex;
use tuki_protocol::{CheckpointAction, CheckpointReply, TurnComparison, TurnSummary};

// A prompt becomes busy before reaching this gate. Restore checks those
// already running and holds the gate across publication of a reviewed batch.
pub(in crate::runtime) static START: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());
mod restore;
mod storage;
pub(super) use restore::Review;
const STALE: &str = "The checkout or a selected file changed. Review the changes again.";
const MISSING: &str = "This turn snapshot is unavailable or has expired.";
const MAX_SCAN: usize = 64 * 1024 * 1024;
const MAX_FILES: usize = 20_000;

#[derive(PartialEq, Eq, Clone, Debug)]
struct File {
    bytes: Vec<u8>,
    mode: u32,
}

fn eligible(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with(':')
        && !path.contains(agent_tools::secrets::PREFIX)
        && relative(path).is_ok()
        && !path.chars().any(char::is_control)
        && path.split('/').all(|part| {
            let name = part.to_ascii_lowercase();
            !matches!(
                name.as_str(),
                "" | "."
                    | ".aws"
                    | ".config"
                    | ".codex"
                    | ".claude"
                    | ".gemini"
                    | ".netrc"
                    | ".git-credentials"
            ) && !unifier::skills::private(name.trim_start_matches('.'))
                && !unifier::skills::private(&name)
        })
}

// Missing is distinct from unreadable, excluded or replaced by a link. Only
// confirmed absence can authorize recreation or deletion.
fn read(root: &Path, name: &str) -> Result<Option<File>> {
    if !eligible(name) {
        return Err(STALE.into());
    }
    let target = super::files::location(root, name)?;
    let Some(mut file) = project_context::regular(&target)? else {
        return Ok(None);
    };
    let meta = file.metadata()?;
    if meta.len() > LIMIT as u64 || meta.permissions().readonly() {
        return Err(STALE.into());
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    (&mut file).take(LIMIT as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() != meta.len() as usize || meta.modified()? != file.metadata()?.modified()? {
        return Err(STALE.into());
    }
    if String::from_utf8_lossy(&bytes).contains(agent_tools::secrets::PREFIX) {
        return Err(STALE.into());
    }
    #[cfg(unix)]
    let mode = std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o777;
    #[cfg(not(unix))]
    let mode = u32::from(meta.permissions().readonly());
    Ok(Some(File { bytes, mode }))
}

struct Scan {
    root: PathBuf,
    checkout: String,
    files: BTreeMap<String, File>,
    excluded: BTreeSet<String>,
    ignored_paths: BTreeSet<String>,
}

async fn identity(root: &Path) -> Result<String> {
    let checkout = git(
        root,
        &[
            "--no-lazy-fetch",
            "rev-parse",
            "--absolute-git-dir",
            "HEAD",
            "--abbrev-ref",
            "HEAD",
        ],
    )
    .await;
    if checkout.is_ok() {
        return checkout;
    }
    // No HEAD object exists in a newly initialized repository. Keep the
    // symbolic name so switching unborn branches also invalidates a review.
    let dir = git(root, &["rev-parse", "--absolute-git-dir"]).await?;
    let branch = git(root, &["symbolic-ref", "HEAD"]).await?;
    if !git(root, &["for-each-ref", "--count=1", branch.trim_end()])
        .await?
        .is_empty()
    {
        return Err(STALE.into());
    }
    Ok(format!("{}\nunborn\n{}", dir.trim_end(), branch))
}

async fn scan(root: PathBuf) -> Result<Scan> {
    if tokio::fs::canonicalize(&root).await? != root {
        return Err(STALE.into());
    }
    let (checkout, names, ignored, ignored_paths) = tokio::try_join!(
        identity(&root),
        git(
            &root,
            &[
                "--no-lazy-fetch",
                "ls-files",
                "--cached",
                "--others",
                "--exclude-standard",
                "-z"
            ]
        ),
        git(
            &root,
            &[
                "--no-lazy-fetch",
                "ls-files",
                "--cached",
                "--ignored",
                "--exclude-standard",
                "-z"
            ]
        ),
        git(
            &root,
            &[
                "--no-lazy-fetch",
                "ls-files",
                "--others",
                "--ignored",
                "--directory",
                "--exclude-standard",
                "-z"
            ]
        )
    )?;
    let snapshot = tokio::task::spawn_blocking(move || -> Result<Scan> {
        let mut excluded: BTreeSet<String> =
            ignored.split_terminator('\0').map(String::from).collect();
        let mut files = BTreeMap::new();
        let mut remaining = MAX_SCAN;
        let start = std::time::Instant::now();
        for (i, name) in names.split_terminator('\0').enumerate() {
            if i >= MAX_FILES || start.elapsed().as_secs() >= 5 {
                return Err("Checkout exceeds the scan budget.".into());
            }
            if excluded.contains(name) {
                continue;
            }
            match read(&root, name) {
                Ok(Some(file)) if file.bytes.len() <= remaining => {
                    remaining -= file.bytes.len();
                    files.insert(name.to_owned(), file);
                }
                Ok(None) => (),
                _ => {
                    excluded.insert(name.to_owned());
                }
            }
        }
        Ok(Scan {
            root,
            checkout,
            files,
            excluded,
            ignored_paths: ignored_paths
                .split_terminator('\0')
                .map(|p| p.trim_end_matches('/').to_owned())
                .collect(),
        })
    })
    .await??;
    if identity(&snapshot.root).await? != snapshot.checkout {
        return Err(STALE.into());
    }
    Ok(snapshot)
}

pub(in crate::runtime) struct Capture {
    before: Scan,
    _budget: tokio::sync::SemaphorePermit<'static>,
}

pub(in crate::runtime) async fn begin(hub: &Hub, thread: &str, project: &Path) -> Option<Capture> {
    // Bound in-flight memory across concurrent agents. A snapshot failure
    // must never cause the prompt to be retried or prevent its delivery.
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let permit = SLOTS.try_acquire().ok()?;
    let root = tokio::fs::canonicalize(project).await.ok()?;
    if !root.ancestors().any(|dir| dir.join(".git").exists()) {
        return None;
    }
    super::check_workspace(hub, thread, project.to_str()?, &root)
        .await
        .ok()?;
    let profile = tokio::fs::canonicalize(crate::paths::get().data.as_ref()?)
        .await
        .ok()?;
    if profile.ancestors().any(|dir| dir.join(".git").exists())
        || root.starts_with(profile.join("turns"))
    {
        return None;
    }
    let before = scan(root).await.ok()?;
    Some(Capture {
        before,
        _budget: permit,
    })
}

struct Pair {
    path: String,
    before: Option<File>,
    after: Option<File>,
    index: String,
}

async fn index(root: &Path) -> Result<BTreeMap<String, String>> {
    let list = git(root, &["--no-lazy-fetch", "ls-files", "--stage", "-z"]).await?;
    let mut entries = BTreeMap::new();
    for row in list.split_terminator('\0') {
        let (entry, path) = row.split_once('\t').ok_or(STALE)?;
        if !entry.ends_with(" 0") {
            return Err(STALE.into());
        }
        entries.insert(path.to_owned(), entry.to_owned());
    }
    Ok(entries)
}

impl Capture {
    pub(in crate::runtime) async fn finish(self, thread: &str) -> Result<TurnSummary> {
        let before = self.before;
        let mut after = scan(before.root.clone()).await?;
        let mut files = before.files;
        let mut incomplete = !before.excluded.is_empty() || !after.excluded.is_empty();
        let mut paths: BTreeSet<_> = files.keys().chain(after.files.keys()).cloned().collect();
        paths.retain(|p| {
            !Path::new(p)
                .ancestors()
                .filter_map(Path::to_str)
                .any(|name| {
                    before.ignored_paths.contains(name) || after.ignored_paths.contains(name)
                })
                && !before.excluded.contains(p)
                && !after.excluded.contains(p)
                && files.get(p) != after.files.get(p)
        });
        if before.checkout != after.checkout {
            // A pull during a turn may change the very same file. Never claim
            // ownership of any path touched by the intervening commits.
            let head = |s: &str| s.lines().nth(1).map(String::from).ok_or(STALE);
            if head(&before.checkout)? == "unborn" || head(&after.checkout)? == "unborn" {
                return Err(STALE.into());
            }
            let changes = git(
                &after.root,
                &[
                    "--no-lazy-fetch",
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-renames",
                    "--name-only",
                    "-z",
                    "--relative",
                    &head(&before.checkout)?,
                    &head(&after.checkout)?,
                    "--",
                    ".",
                ],
            )
            .await?;
            for path in changes.split_terminator('\0') {
                incomplete |= paths.remove(path);
            }
        }
        let mut staged = if paths.is_empty() {
            BTreeMap::new()
        } else {
            index(&after.root).await?
        };
        let mut changed = vec![];
        for path in paths {
            if !after.files.contains_key(&path) && after.root.join(&path).try_exists()? {
                incomplete = true;
                continue;
            }
            changed.push(Pair {
                before: files.remove(&path),
                after: after.files.remove(&path),
                index: staged.remove(&path).unwrap_or_default(),
                path,
            });
        }
        let summary = TurnSummary {
            id: uuid(),
            files: changed.len() as u32,
            incomplete,
        };
        if !changed.is_empty() {
            let key = storage::Key::new(thread, &after.root, &summary.id)?;
            storage::save(key, after.checkout, changed).await?;
        }
        Ok(summary)
    }
}

fn comparison(pair: &Pair, reverse: bool) -> TurnComparison {
    let (a, b) = if reverse {
        (&pair.after, &pair.before)
    } else {
        (&pair.before, &pair.after)
    };
    let text = |v: &Option<File>| {
        v.as_ref()
            .filter(|f| !f.bytes.contains(&0))
            .and_then(|f| String::from_utf8(f.bytes.clone()).ok())
    };
    let before = text(a);
    let after = text(b);
    let binary = a.is_some() != before.is_some() || b.is_some() != after.is_some();
    let line_endings = before
        .as_deref()
        .zip(after.as_deref())
        .and_then(|(x, y)| super::checkpoints::line_ending_change(x, y));
    TurnComparison {
        path: pair.path.clone(),
        before,
        after,
        line_endings,
        binary,
        before_size: a.as_ref().map(|f| f.bytes.len() as u32),
        after_size: b.as_ref().map(|f| f.bytes.len() as u32),
        before_mode: a.as_ref().map(|f| f.mode),
        after_mode: b.as_ref().map(|f| f.mode),
    }
}

pub(super) async fn command(
    hub: &Hub,
    viewer: &mut Viewer,
    thread: &str,
    project: String,
    root: PathBuf,
    action: CheckpointAction,
    review: &Mutex<Option<Review>>,
) -> Result<CheckpointReply> {
    use CheckpointAction::*;
    let id = match &action {
        Recovery => {
            return Ok(CheckpointReply::Recovery(
                storage::recovery(thread, &root).await?,
            ));
        }
        Turn { id }
        | Compare { id, .. }
        | ReviewFiles { id, .. }
        | NextFiles { id, .. }
        | ApplyFiles { id, .. } => id,
        _ => unreachable!(),
    };
    let key = storage::Key::new(thread, &root, id)?;
    let last = {
        let data = hub.data.lock().await;
        let t = data.threads.get(thread).ok_or(MISSING)?;
        t.entries
            .iter()
            .rev()
            .find(|e| e.fields["turnBoundary"] == true || e.fields["turnChanges"].is_object())
            .and_then(|e| e.fields["turnChanges"]["id"].as_str())
            .map(String::from)
    };
    if last.as_ref() != Some(id)
        && (!matches!(
            action,
            Turn { .. } | ReviewFiles { undo: true, .. } | NextFiles { .. } | ApplyFiles { .. }
        ) || storage::recovery(thread, &root).await?.as_ref() != Some(id))
    {
        return Err(MISSING.into());
    }
    match action {
        Turn { .. } => Ok(CheckpointReply::Turn(storage::list(key).await?)),
        Compare { path, .. } => {
            let (_, pairs) = storage::load(key, vec![path]).await?;
            Ok(CheckpointReply::Compare(comparison(&pairs[0], false)))
        }
        ReviewFiles { .. } | NextFiles { .. } | ApplyFiles { .. } => {
            restore::run(hub, viewer, &project, key, action, review).await
        }
        _ => unreachable!(),
    }
}

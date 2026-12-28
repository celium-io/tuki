use super::super::files;
use super::{Digest, Hub, Path, Result, Sha256, git};
use tuki_protocol::{ConflictChoice, ConflictFile, GitProgress, MergeState};

pub(in crate::runtime::workspace) async fn operation(root: &Path) -> Result<Option<GitProgress>> {
    let dir = git(root, &["rev-parse", "--absolute-git-dir"]).await?;
    let dir = Path::new(dir.trim_end_matches(['\r', '\n']));
    for (name, op) in [
        ("rebase-apply/applying", GitProgress::Apply),
        ("rebase-apply", GitProgress::Rebase),
        ("rebase-merge", GitProgress::Rebase),
        ("CHERRY_PICK_HEAD", GitProgress::CherryPick),
        ("REVERT_HEAD", GitProgress::Revert),
        ("MERGE_HEAD", GitProgress::Merge),
    ] {
        if dir.join(name).try_exists()? {
            return Ok(Some(op));
        }
    }
    Ok(None)
}

async fn identity(root: &Path) -> Result<String> {
    let dir = git(root, &["rev-parse", "--absolute-git-dir"]).await?;
    let started = tokio::fs::metadata(Path::new(dir.trim_end()).join("MERGE_HEAD"))
        .await?
        .modified()?;
    let refs = git(root, &["rev-parse", "HEAD", "MERGE_HEAD", "AUTO_MERGE"]).await?;
    Ok(format!("{refs}{started:?}"))
}

pub(super) async fn remember(hub: &Hub, root: &Path, head: &str, source: &str) {
    if let Ok(key) = identity(root).await
        && key.starts_with(&format!("{head}\n{source}\n"))
    {
        hub.merge_reviews.lock().await.insert(root.to_owned(), key);
    }
}

async fn untouched(hub: &Hub, root: &Path) -> bool {
    let Ok(key) = identity(root).await else {
        return false;
    };
    if hub.merge_reviews.lock().await.get(root) != Some(&key) {
        return false;
    }
    // A plain git add can replace unmerged stages with Git's unchanged conflict text.
    // Check staged and unstaged edits separately so one cannot hide the other.
    for mode in [&[][..], &["--cached", "--diff-filter=u"][..]] {
        let mut args = vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--quiet",
            "--ignore-submodules=none",
        ];
        args.extend(mode);
        args.extend(["AUTO_MERGE", "--"]);
        if git(root, &args).await.is_err() {
            return false;
        }
    }
    true
}

async fn markers(root: &Path) -> Result<Vec<String>> {
    let output = super::super::git::bytes(
        root,
        &[
            "diff",
            "--cached",
            "--check",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--",
        ],
        None,
        false,
    )
    .await?;
    let mut paths = Vec::new();
    for line in String::from_utf8_lossy(&output).lines() {
        if let Some((file, _)) = line
            .strip_suffix(": leftover conflict marker")
            .and_then(|s| s.rsplit_once(':'))
            && paths.last().map(String::as_str) != Some(file)
        {
            paths.push(file.to_owned());
        }
    }
    Ok(paths)
}

fn read_files(root: &Path, status: &str) -> Result<(Vec<ConflictFile>, Sha256)> {
    let mut hash = Sha256::new();
    let mut conflicts = Vec::new();
    for record in status
        .split_terminator('\0')
        .filter(|r| r.starts_with("u "))
    {
        let fields: Vec<_> = record.splitn(11, ' ').collect();
        let [_, code, _, _, ours, theirs, _, _, _, _, path] = fields[..] else {
            return Err("Invalid conflict entry.".into());
        };
        let regular = [ours, theirs]
            .iter()
            .all(|m| matches!(*m, "100644" | "100755" | "000000"));
        let version = regular
            .then(|| {
                files::location(root, path)
                    .and_then(|file| files::fingerprint(&file))
                    .ok()
            })
            .flatten();
        let missing = matches!(version, Some(None));
        let mut binary = false;
        if let Some(Some((stamp, detected))) = &version {
            hash.update(stamp);
            binary = *detected;
        }
        hash.update([version.is_some() as u8, missing as u8]);
        conflicts.push(ConflictFile {
            path: path.into(),
            code: code.into(),
            supported: version.is_some(),
            binary,
            missing,
        });
    }
    Ok((conflicts, hash))
}

pub(super) async fn pending(
    hub: &Hub,
    root: &Path,
    status: &str,
    hash: &mut Sha256,
) -> Result<Option<MergeState>> {
    let conflicts = if status
        .split_terminator('\0')
        .any(|line| line.starts_with("u "))
    {
        let root = root.to_owned();
        let status = status.to_owned();
        let (files, contents) =
            tokio::task::spawn_blocking(move || read_files(&root, &status)).await??;
        hash.update(contents.finalize());
        files
    } else {
        Vec::new()
    };
    let Some(operation) = operation(root)
        .await?
        .or_else(|| (!conflicts.is_empty()).then_some(GitProgress::Conflicts))
    else {
        return Ok(None);
    };
    let mut visible = true;
    if !super::super::git::ls_files(root, &["ls-files", "--stage", "-v", "-z"], |entry| {
        visible &= entry.starts_with(b"H ") || entry.starts_with(b"M ");
        hash.update(entry);
        hash.update([0]);
    })
    .await?
    {
        return Err("Cannot verify the Git index.".into());
    }
    hash.update(serde_json::to_vec(&operation)?);
    let merge = operation == GitProgress::Merge;
    if merge {
        hash.update(git(root, &["rev-parse", "HEAD", "MERGE_HEAD"]).await?);
    }
    let can_abort = merge && visible && untouched(hub, root).await;
    let ready = merge
        && conflicts.is_empty()
        && git(
            root,
            &["diff", "--no-ext-diff", "--no-textconv", "--quiet", "--"],
        )
        .await
        .is_ok();
    let markers = if merge && conflicts.is_empty() {
        markers(root).await?
    } else {
        Vec::new()
    };
    hash.update([can_abort as u8, ready as u8]);
    hash.update(serde_json::to_vec(&markers)?);
    Ok(Some(MergeState {
        operation,
        conflicts,
        markers,
        can_abort,
        ready,
    }))
}

pub(super) async fn resolve(
    root: &Path,
    state: &MergeState,
    path: &str,
    choice: ConflictChoice,
) -> Result<()> {
    let file = state
        .conflicts
        .iter()
        .find(|f| f.path == path && f.supported)
        .ok_or("Review this conflict again before resolving it.")?;
    let side = match choice {
        ConflictChoice::Working => None,
        ConflictChoice::Current => {
            Some(("--ours", file.code.starts_with('D') || file.code == "UA"))
        }
        ConflictChoice::Incoming => {
            Some(("--theirs", file.code.ends_with('D') || file.code == "AU"))
        }
    };
    if let Some((option, deleted)) = side {
        if deleted {
            git(root, &["rm", "-f", "--", path]).await?;
            return Ok(());
        }
        git(root, &["checkout", option, "--", path]).await?;
    }
    git(root, &["add", "--", path]).await?;
    Ok(())
}

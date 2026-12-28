use super::{Digest, Hub, Path, RepositoryInfo, Result, Sha256, git, relative};
use tuki_protocol::{MergeState, RepositoryHistory};

pub(super) async fn resolve(root: &Path, info: &RepositoryInfo, source: &str) -> Result<String> {
    let valid = source
        .strip_prefix("refs/heads/")
        .is_some_and(|name| info.branches.iter().any(|b| b == name))
        || source
            .strip_prefix("refs/remotes/")
            .is_some_and(|name| info.tracking.iter().any(|b| b == name));
    if !valid {
        return Err("Select an existing branch.".into());
    }
    Ok(git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{source}^{{commit}}"),
        ],
    )
    .await?
    .trim()
    .into())
}

pub(super) async fn read(
    root: &Path,
    info: &RepositoryInfo,
    source: Option<String>,
    incoming: bool,
    skip: u32,
    path: Option<String>,
) -> Result<RepositoryHistory> {
    let head = info.head.as_deref().ok_or("Make a commit first.")?;
    let mut range = head.to_owned();
    let mut files = Vec::new();
    let mut patch = None;
    if let Some(source) = source {
        let tip = resolve(root, info, &source).await?;
        let (base, end) = if incoming {
            (head, tip.as_str())
        } else {
            (tip.as_str(), head)
        };
        range = format!("{base}..{end}");
        let compare = format!("{base}...{end}");
        files = git(
            root,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--name-only",
                "-z",
                &compare,
                "--",
            ],
        )
        .await?
        .split_terminator('\0')
        .map(String::from)
        .collect();
        if let Some(path) = path {
            relative(&path)?;
            if !files.contains(&path) {
                return Err("Select a file in this comparison.".into());
            }
            patch = Some(
                git(
                    root,
                    &[
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--no-color",
                        "--no-renames",
                        &compare,
                        "--",
                        &path,
                    ],
                )
                .await?,
            );
        }
    }
    let mut commits: Vec<_> = git(
        root,
        &[
            "log",
            "--no-decorate",
            "--no-show-signature",
            "--format=%h %s",
            "-51",
            &format!("--skip={skip}"),
            &range,
            "--",
        ],
    )
    .await?
    .lines()
    .map(String::from)
    .collect();
    let more = commits.len() > 50;
    commits.truncate(50);
    Ok(RepositoryHistory {
        commits,
        more,
        files,
        patch,
    })
}

// Bind recovery to the merge parents, staged blobs and the exact unresolved index.
// AUTO_MERGE contains Git's original working files, including conflict markers.
async fn fingerprint(root: &Path) -> Result<String> {
    let parents = git(root, &["rev-parse", "HEAD", "MERGE_HEAD"]).await?;
    let mut stamp = Sha256::new().chain_update(parents);
    if !super::super::git::ls_files(root, &["ls-files", "--stage", "-v", "-z"], |entry| {
        stamp.update(entry);
        stamp.update([0]);
    })
    .await?
    {
        return Err("Cannot verify the merge index.".into());
    }
    Ok(super::super::files::hex(stamp))
}

pub(super) async fn remember_conflict(hub: &Hub, root: &Path) -> Result<()> {
    let original = fingerprint(root).await?;
    hub.merge_reviews
        .lock()
        .await
        .insert(root.to_owned(), original);
    Ok(())
}

pub(super) async fn pending(
    hub: &Hub,
    root: &Path,
    hash: &mut Sha256,
) -> Result<Option<MergeState>> {
    if !super::merging(root).await? {
        return Ok(None);
    }
    let stamp = fingerprint(root).await?;
    let conflicts: Vec<_> = git(
        root,
        &["diff", "--name-only", "--diff-filter=U", "-z", "--"],
    )
    .await?
    .split_terminator('\0')
    .map(String::from)
    .collect();
    let can_abort = !conflicts.is_empty()
        && hub.merge_reviews.lock().await.get(root) == Some(&stamp)
        && git(
            root,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--quiet",
                "AUTO_MERGE",
                "--",
            ],
        )
        .await
        .is_ok();
    let ready = conflicts.is_empty()
        && git(
            root,
            &["diff", "--no-ext-diff", "--no-textconv", "--quiet", "--"],
        )
        .await
        .is_ok();
    hash.update(stamp);
    hash.update([can_abort as u8, ready as u8]);
    Ok(Some(MergeState {
        conflicts,
        can_abort,
        ready,
    }))
}

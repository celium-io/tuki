use super::{Path, RepositoryInfo, Result, git, relative};
use tuki_protocol::{HistoryCommit, RepositoryHistory};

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
    commit: Option<String>,
) -> Result<RepositoryHistory> {
    let head = info.head.as_deref().ok_or("Make a commit first.")?;
    let mut range = head.to_owned();
    let mut comparison = None;
    if let Some(source) = source {
        let tip = resolve(root, info, &source).await?;
        let (base, end) = if incoming {
            (head, tip.as_str())
        } else {
            (tip.as_str(), head)
        };
        range = format!("{base}..{end}");
        comparison = Some(format!("{base}...{end}"));
    }
    let log = git(
        root,
        &[
            "log",
            "--no-decorate",
            "--no-show-signature",
            "-z",
            "--format=%H%x00%an%x00%aI%x00%s",
            "-51",
            &format!("--skip={skip}"),
            &range,
            "--",
        ],
    )
    .await?;
    let mut commits = Vec::new();
    let mut fields = log.split_terminator('\0');
    while let Some(id) = fields.next() {
        let mut field = || {
            fields
                .next()
                .map(String::from)
                .ok_or("Incomplete history entry.")
        };
        commits.push(HistoryCommit {
            id: id.into(),
            author: field()?,
            date: field()?,
            subject: field()?,
        });
    }
    let more = commits.len() > 50;
    commits.truncate(50);
    let mut files = Vec::new();
    let mut patch = None;
    let revision = if let Some(id) = commit {
        if !commits.iter().any(|c| c.id == id) {
            return Err("Select a commit on this page.".into());
        }
        Some(vec![
            "show".to_owned(),
            "--format=".into(),
            "--no-show-signature".into(),
            "--diff-merges=first-parent".into(),
            "--root".into(),
            id,
        ])
    } else {
        comparison.map(|range| vec!["diff".to_owned(), range])
    };
    if let Some(revision) = revision {
        let mut args: Vec<_> = revision.iter().map(String::as_str).collect();
        args.extend([
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-renames",
        ]);
        let mut list = args.clone();
        list.extend(["--name-only", "-z", "--"]);
        files = git(root, &list)
            .await?
            .split_terminator('\0')
            .map(String::from)
            .collect();
        if let Some(path) = path {
            relative(&path)?;
            if !files.contains(&path) {
                return Err("Select a file in this comparison.".into());
            }
            args.extend(["--", &path]);
            patch = Some(git(root, &args).await?);
        }
    }
    Ok(RepositoryHistory {
        commits,
        more,
        files,
        patch,
    })
}

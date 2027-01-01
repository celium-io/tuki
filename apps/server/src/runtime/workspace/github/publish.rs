use super::{Arc, GithubAction, Hub, Result, cli, tracked, workspace, write};
use sha2::{Digest, Sha256};
use std::path::Path;
use tuki_protocol::{
    GitAction, GithubReply, GithubWrite, PublishPlan, PublishResult, PublishReview, PublishStart,
};
use workspace::git;

const STALE: &str =
    "The checkout or destination changed. Review the branch and staged changes again.";

async fn destination(path: &Path, root: &str) -> Result<(String, String, String)> {
    let repo = cli::origin(root).await?;
    let push = git(path, &["remote", "get-url", "--push", "--all", "origin"]).await?;
    if cli::repository_name(push.trim_end_matches(['\n', '\r']))? != repo {
        return Err("The push destination differs from the GitHub origin.".into());
    }
    let branch = git(path, &["branch", "--show-current"]).await?;
    if branch.trim().is_empty() {
        return Err("Switch to a branch before publishing.".into());
    }
    let head = git(path, &["--no-lazy-fetch", "rev-parse", "--verify", "HEAD"])
        .await
        .map_err(|_| "Make the first commit before opening a pull request.")?;
    Ok((
        repo,
        branch.trim_end().to_owned(),
        head.trim_end().to_owned(),
    ))
}

impl Hub {
    async fn publish_root(&self, id: &str, tracked_id: Option<&str>) -> Result<String> {
        let root = self
            .data
            .lock()
            .await
            .repository_root(id, tracked_id)?
            .to_owned();
        if tracked_id.is_some() {
            tracked::validate_repository(&root).await?;
        }
        Ok(root)
    }

    pub(in crate::runtime) async fn review_publish(
        &self,
        id: &str,
        tracked_id: Option<&str>,
        snapshot: &str,
    ) -> Result<PublishReview> {
        let root = self.publish_root(id, tracked_id).await?;
        let canonical = tokio::fs::canonicalize(&root).await?;
        let path = canonical.as_path();
        let (repo, branch, head) = destination(path, &root).await?;
        let page = workspace::changes(path, None).await?;
        if page.blocked.is_some() || page.snapshot.as_deref() != Some(snapshot) {
            return Err(STALE.into());
        }
        let base = git(
            path,
            &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
        )
        .await
        .unwrap_or_default();
        let unpublished = git(
            path,
            &[
                "--no-lazy-fetch",
                "log",
                "--no-show-signature",
                "--format=%h %s",
                &head,
                "--not",
                "--remotes=origin",
                "--",
            ],
        )
        .await?;
        Ok(PublishReview {
            repo,
            branch,
            head,
            base: base
                .trim()
                .strip_prefix("origin/")
                .unwrap_or_default()
                .to_owned(),
            unpublished,
            snapshot: snapshot.to_owned(),
        })
    }

    pub(in crate::runtime) async fn publish(
        self: &Arc<Self>,
        id: &str,
        tracked_id: Option<&str>,
        plan: PublishPlan,
    ) -> Result<PublishResult> {
        let root = self.publish_root(id, tracked_id).await?;
        let canonical = tokio::fs::canonicalize(&root).await?;
        let path = canonical.as_path();
        let _lock = workspace::git_lock(path).await?;
        let review = &plan.review;
        let repo = &review.repo;
        let branch = &review.branch;
        write::validate_pull(&plan.title, &plan.body, branch, &plan.base)?;
        let check = async |expected: &str| -> Result<()> {
            let (current, name, head) = destination(path, &root).await?;
            if &current != repo
                || &name != branch
                || head != expected
                || tokio::fs::canonicalize(&root).await? != canonical
                || self.publish_root(id, tracked_id).await? != root
            {
                return Err(STALE.into());
            }
            Ok(())
        };
        let receipt = |step: &PublishStart| -> Result<[u8; 32]> {
            Ok(Sha256::digest(serde_json::to_vec(&(id, tracked_id, &root, review, step))?).into())
        };
        let head = match plan.start {
            PublishStart::Commit => {
                if self
                    .review_publish(id, tracked_id, &review.snapshot)
                    .await?
                    != *review
                {
                    return Err(STALE.into());
                }
                let tree = git(path, &["--no-lazy-fetch", "write-tree"]).await?;
                let page = workspace::changes(path, None).await?;
                workspace::review_change(
                    path,
                    &GitAction::Commit {
                        message: plan.message.clone(),
                        snapshot: review.snapshot.clone(),
                        job: None,
                    },
                    &page,
                )?;
                check(&review.head).await?;
                workspace::commit(path, &plan.message, true).await?;
                self.data
                    .lock()
                    .await
                    .git_revisions
                    .insert(root.clone(), crate::runtime::uuid());
                self.notify();
                let info = git(
                    path,
                    &[
                        "--no-lazy-fetch",
                        "log",
                        "-1",
                        "--no-show-signature",
                        "--format=%H%n%P%n%T%n%B",
                        "HEAD",
                        "--",
                    ],
                )
                .await?;
                let mut parts = info.splitn(4, '\n');
                let head = parts.next().ok_or(STALE)?.to_owned();
                if parts.next() != Some(review.head.as_str())
                    || parts.next() != Some(tree.trim())
                    || parts.next().map(str::trim) != Some(plan.message.trim())
                {
                    return Err("Created a local commit, but its contents changed. Inspect it before pushing manually.".into());
                }
                head
            }
            PublishStart::Push { ref head } | PublishStart::Pull { ref head } => head.clone(),
        };
        check(&head).await?;
        if !matches!(plan.start, PublishStart::Commit) {
            let mut d = self.data.lock().await;
            let t = d.thread(id)?;
            if t.publish_retry != Some(receipt(&plan.start)?) {
                return Err(
                    "Review the current branch. This publication cannot be retried.".into(),
                );
            }
            t.publish_retry = None;
        }
        if !matches!(plan.start, PublishStart::Pull { .. }) {
            let reference = format!("{head}:refs/heads/{branch}");
            if let Err(error) = workspace::git::execute(
                path,
                &[
                    "push",
                    "--no-force",
                    "--no-follow-tags",
                    "--recurse-submodules=no",
                    "--",
                    "origin",
                    &reference,
                ],
                None,
                true,
            )
            .await
            {
                let next = PublishStart::Push { head };
                self.data.lock().await.thread(id)?.publish_retry = Some(receipt(&next)?);
                return Ok(PublishResult::Stopped {
                    next,
                    error: format!("Local commit saved. Check the remote before retrying. {error}"),
                });
            }
            check(&head).await?;
        }
        let change = GithubWrite::CreatePull {
            title: plan.title,
            body: plan.body,
            branch: branch.clone(),
            base: plan.base,
            head: head.clone(),
            draft: plan.draft,
        };
        let result = self
            .github(id, repo, GithubAction::Write { change }, None, tracked_id)
            .await;
        match result {
            Ok(GithubReply::Write(receipt)) if receipt.number.is_some_and(|number| number > 0) => {
                Ok(PublishResult::Opened {
                    number: receipt.number.unwrap(),
                })
            }
            other => {
                let next = PublishStart::Pull { head };
                self.data.lock().await.thread(id)?.publish_retry = Some(receipt(&next)?);
                Ok(PublishResult::Stopped {
                    next,
                    error: format!(
                        "Pushed the commit. Check GitHub before retrying creation. {}",
                        other.err().map(|e| e.to_string()).unwrap_or_default()
                    ),
                })
            }
        }
    }
}

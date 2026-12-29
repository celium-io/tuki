//! Review exactly the family that organization would move. Never fetch or update a ref.
use crate::runtime::{
    Data, Duration, Hub, Result, Viewer, github, tracked,
    workspace::{git, merging, tracked_index},
    worktrees,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path};
use tokio::time::{Instant, timeout, timeout_at};
use tuki_protocol::{
    GithubItem, GithubKind, Settlement, SettlementPull, SettlementRepository, SettlementTask,
    ThreadImpact, ThreadOrganization,
};

struct Comparison {
    repo: String,
    branch: String,
    base: Option<String>,
}

#[derive(Default)]
struct Review {
    evidence: Settlement,
    roots: BTreeMap<String, (String, bool)>,
    links: BTreeMap<(String, String), (Option<String>, String, bool)>,
    digest: Sha256,
}

impl Data {
    fn review_inputs(&self, id: &str) -> Result<(ThreadImpact, Review)> {
        let mut ids = self.organization_ids(id, &ThreadOrganization::Settled)?;
        ids.sort();
        let mut review = Review::default();
        let mut tasks = BTreeMap::new();
        let impact = self.visit_impact(id, |thread, task, title| {
            tasks.insert(
                task.to_owned(),
                SettlementTask {
                    thread_id: thread.to_owned(),
                    title: title.to_owned(),
                },
            );
        })?;
        review
            .digest
            .update(serde_json::to_vec(&(&tasks, impact.remote_tasks))?);
        review.evidence.tasks = tasks.into_values().collect();
        for key in ids {
            let thread = &self.threads[&key];
            let root = &thread.meta.workspace;
            review.digest.update(serde_json::to_vec(&(
                &key,
                root,
                &thread.organization_revision,
                &thread.meta.draft,
                &thread.meta.draft_files,
                thread.meta.draft_generation,
                &thread.task_revision,
                &thread.meta.work,
                &thread.meta.fields["githubLinks"],
            ))?);
            if key == id || !review.roots.contains_key(root) {
                review
                    .roots
                    .insert(root.clone(), (key.clone(), self.is_worktree(root)));
            }
            for link in github::links(thread)?
                .into_iter()
                .filter(|l| l.kind == GithubKind::Pull)
            {
                let source = self
                    .repository_root(&key, link.tracked_id.as_deref())
                    .ok()
                    .map(str::to_owned);
                review.links.insert(
                    (link.repo, link.id),
                    (source, link.title, link.tracked_id.is_some()),
                );
            }
        }
        review.digest.update(serde_json::to_vec(
            &review.links.values().collect::<Vec<_>>(),
        )?);
        Ok((impact, review))
    }
}

impl Hub {
    pub(in crate::runtime) async fn removal_impact(
        &self,
        v: &mut Viewer,
        thread_id: String,
    ) -> Result<ThreadImpact> {
        let (root, checkout, boards) = {
            let data = self.data.lock().await;
            let root = &data
                .threads
                .get(&thread_id)
                .ok_or("Unknown thread")?
                .meta
                .workspace;
            // Side chats are archived and deleted with their thread.
            let mut boards = data.side_chats(&thread_id);
            boards.push(thread_id.clone());
            (root.clone(), data.is_worktree(root), boards)
        };
        let status = if checkout || worktrees::checkout_branch(&root, false).await.is_some() {
            Some(tuki_protocol::RetainedCheckout {
                dirty: worktrees::has_local_files(&root).await.ok(),
            })
        } else {
            None
        };
        let mut readers = None;
        for id in boards {
            // A damaged board is deleted too, and must not block that.
            if let Some(count) = self.board_readers(&id).await.unwrap_or(Some(0)) {
                *readers.get_or_insert(0) += count;
            }
        }
        v.check_connected()?;
        let data = self.data.lock().await;
        let mut impact = data.thread_impact(&thread_id)?;
        if root != data.threads[&thread_id].meta.workspace {
            return Err("Thread moved. Review it again.".into());
        }
        impact.checkout = status;
        impact.board_readers = readers;
        Ok(impact)
    }

    pub(in crate::runtime) async fn settlement(
        &self,
        id: &str,
        restricted: bool,
    ) -> Result<(tokio::sync::MutexGuard<'_, Data>, ThreadImpact)> {
        let (mut impact, mut review) = self.data.lock().await.review_inputs(id)?;
        let original = review.digest.clone().finalize();
        if restricted {
            // A workspace grant allows organization but not task, GitHub or arbitrary folder reads.
            review.evidence.tasks.clear();
            review.unavailable("Task, pull request and checkout checks require host access.");
            impact.tasks = 0;
            impact.unfinished = 0;
            impact.remote_tasks = 0;
        } else {
            review.inspect().await;
        }
        let data = self.data.lock().await;
        if data.review_inputs(id)?.1.digest.finalize() != original {
            return Err("Work changed. Review this thread again.".into());
        }
        let mut evidence = review.evidence;
        evidence.needs_review = evidence.unknown
            || !evidence.tasks.is_empty()
            || impact.remote_tasks > 0
            || !evidence.pulls.is_empty()
            || evidence
                .repositories
                .iter()
                .any(|r| r.dirty != Some(false) || r.ahead != Some(0));
        review.digest.update(serde_json::to_vec(&evidence)?);
        evidence.revision = URL_SAFE_NO_PAD.encode(review.digest.finalize());
        impact.settlement = Some(evidence);
        Ok((data, impact))
    }
}

impl Review {
    fn unavailable(&mut self, reason: &str) {
        self.evidence.unknown = true;
        let message = self.evidence.unavailable.get_or_insert_default();
        if !message.contains(reason) {
            if !message.is_empty() {
                message.push(' ');
            }
            message.push_str(reason);
        }
    }

    fn record(&mut self, repo: String, item: GithubItem) {
        self.digest.update(item.head.as_bytes());
        if !self
            .evidence
            .pulls
            .iter()
            .any(|p| p.repo == repo && p.id == item.id)
        {
            self.evidence.pulls.push(SettlementPull {
                repo,
                id: item.id,
                title: item.title,
                open: Some(true),
                base: Some(item.base),
            });
        }
    }

    async fn inspect(&mut self) {
        let deadline = Instant::now() + Duration::from_secs(6);
        for ((repo, id), (root, title, tracked)) in std::mem::take(&mut self.links) {
            let check = async {
                let path = root.as_deref().ok_or("Repository unavailable")?;
                if tracked {
                    tracked::validate_repository(path).await?;
                }
                if github::origin(path).await? != repo {
                    return Err("Origin changed".into());
                }
                let item = github::lookup_pull(&repo, &id).await?;
                if github::origin(path).await? != repo {
                    return Err("Origin changed".into());
                }
                Result::Ok(item)
            };
            match timeout_at(deadline, check).await {
                Ok(Ok(Some(item))) => self.record(repo, item),
                Ok(Ok(None)) => (),
                _ => self.evidence.pulls.push(SettlementPull {
                    repo,
                    id,
                    title,
                    open: None,
                    base: None,
                }),
            }
        }
        // Finish every network read before sampling any checkout. A slow child
        // lookup must not leave its parent's earlier status valid for confirmation.
        let roots = std::mem::take(&mut self.roots);
        let mut comparisons = BTreeMap::new();
        for (root, (_, managed)) in &roots {
            match timeout_at(deadline, self.branch_base(root, *managed)).await {
                Ok(Ok(Some(comparison))) => {
                    comparisons.insert(root.clone(), comparison);
                }
                Ok(Ok(None)) => (),
                _ => self.unavailable("Could not check pull requests for the current branch."),
            }
        }
        let deadline = Instant::now() + Duration::from_secs(6);
        for (root, (thread_id, managed)) in roots {
            let path = Path::new(&root);
            let comparison = comparisons.remove(&root);
            let mut row = SettlementRepository {
                thread_id,
                dirty: None,
                ahead: None,
                target: None,
            };
            match timeout_at(deadline, self.checkout(path, managed, comparison, &mut row)).await {
                Ok(Ok(false)) => continue,
                Ok(Ok(true)) => (),
                _ => self.unavailable("Could not verify the checkout or compare its commits."),
            }
            self.evidence.repositories.push(row);
        }
    }

    async fn is_repository(path: &Path, managed: bool) -> Result<bool> {
        if !tokio::fs::metadata(path).await?.is_dir() {
            return Err("Missing folder".into());
        }
        if managed && !tokio::fs::try_exists(path.join(".git")).await? {
            return Err("Missing worktree metadata".into());
        }
        for parent in path.ancestors() {
            if tokio::fs::try_exists(parent.join(".git")).await? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    async fn branch_base(&mut self, root: &str, managed: bool) -> Result<Option<Comparison>> {
        let path = Path::new(root);
        if !Self::is_repository(path, managed).await? {
            return Ok(None);
        }
        let Ok(repo) = github::origin(root).await else {
            return Ok(None);
        };
        let reference = git(path, &["symbolic-ref", "--quiet", "HEAD"]).await?;
        let branch = reference
            .trim()
            .strip_prefix("refs/heads/")
            .ok_or("Missing branch")?;
        let mut base = None;
        let items = timeout(Duration::from_secs(3), github::branch_pulls(&repo, branch)).await??;
        for item in items {
            if base.as_ref().is_some_and(|name| name != &item.base) {
                self.unavailable("Pull requests use different base branches.");
            }
            base = Some(item.base.clone());
            self.record(repo.clone(), item);
        }
        Ok(Some(Comparison {
            repo,
            branch: branch.to_owned(),
            base,
        }))
    }

    async fn checkout(
        &mut self,
        path: &Path,
        managed: bool,
        comparison: Option<Comparison>,
        row: &mut SettlementRepository,
    ) -> Result<bool> {
        if !Self::is_repository(path, managed).await? {
            return Ok(false);
        }
        let root = path.to_str().ok_or("Unknown path")?;
        let status = git(
            path,
            &[
                "--no-lazy-fetch",
                "status",
                "--porcelain=v2",
                "--branch",
                "-z",
                "--untracked-files=all",
                "--ignore-submodules=none",
            ],
        )
        .await?;
        self.digest.update(status.as_bytes());
        // Choosing our version for every conflict can leave a clean diff before commit.
        let pending = merging(path).await?;
        self.digest.update([pending as u8]);
        let dirty = pending
            || status
                .split('\0')
                .any(|line| !line.is_empty() && !line.starts_with("# "));
        if dirty {
            row.dirty = Some(true);
        } else if let Some((_, files)) = tracked_index(path).await
            && files
                .split_terminator('\0')
                .all(|entry| entry.starts_with("H "))
        {
            row.dirty = Some(false);
        }
        let branch = status
            .split('\0')
            .find_map(|line| line.strip_prefix("# branch.head "))
            .ok_or("Missing branch")?;
        let mut needs_tracking_base = false;
        let mut remote = String::from("origin");
        let base = if let Some(checked) = comparison {
            if branch != checked.branch || github::origin(root).await? != checked.repo {
                return Err("Checkout changed during review.".into());
            }
            self.digest.update(checked.repo.as_bytes());
            checked.base
        } else {
            let names = git(path, &["remote"]).await?;
            if !names.is_empty() {
                needs_tracking_base = true;
                if !names.lines().any(|s| s == "origin") {
                    if names.lines().count() != 1 {
                        return Err("Missing default remote.".into());
                    }
                    remote = names.trim().to_owned();
                }
                let origin = git(path, &["remote", "get-url", "--all", "--", &remote]).await?;
                self.digest.update(origin.as_bytes());
                let url = origin.trim();
                let github = reqwest::Url::parse(url)
                    .ok()
                    .and_then(|url| url.host_str().map(|h| h.eq_ignore_ascii_case("github.com")))
                    .unwrap_or_else(|| {
                        url.split_once(':').is_some_and(|(host, _)| {
                            host.rsplit('@')
                                .next()
                                .is_some_and(|name| name.eq_ignore_ascii_case("github.com"))
                        })
                    });
                if origin.lines().count() != 1 || github {
                    self.unavailable(
                        "Could not verify the GitHub origin and branch pull requests.",
                    );
                }
            }
            None
        };
        let default = git(
            path,
            &[
                "symbolic-ref",
                "--quiet",
                &format!("refs/remotes/{remote}/HEAD"),
            ],
        )
        .await
        .ok();
        let names = if let Some(name) = base.or_else(|| {
            default
                .as_deref()?
                .trim()
                .strip_prefix(&format!("refs/remotes/{remote}/"))
                .map(str::to_owned)
        }) {
            vec![name]
        } else {
            vec!["main".into(), "master".into()]
        };
        let mut refs = Vec::new();
        for name in names {
            refs.push((
                format!("refs/remotes/{remote}/{name}"),
                format!("{remote}/{name}"),
            ));
            if !needs_tracking_base {
                refs.push((format!("refs/heads/{name}"), name));
            }
        }
        for (reference, name) in refs {
            let Ok(target) = git(
                path,
                &[
                    "--no-lazy-fetch",
                    "rev-parse",
                    "--verify",
                    "--end-of-options",
                    &format!("{reference}^{{commit}}"),
                ],
            )
            .await
            else {
                continue;
            };
            self.digest.update(target.as_bytes());
            row.target = Some(name);
            let head = status
                .strip_prefix("# branch.oid ")
                .and_then(|s| s.split('\0').next())
                .ok_or("Missing commit")?;
            row.ahead = Some(
                git(
                    path,
                    &[
                        "--no-lazy-fetch",
                        "rev-list",
                        "--count",
                        head,
                        "--not",
                        target.trim(),
                        "--",
                    ],
                )
                .await?
                .trim()
                .parse()?,
            );
            break;
        }
        if needs_tracking_base && row.ahead.is_none() {
            self.unavailable("Fetch the remote base branch to compare local commits.");
        }
        Ok(true)
    }
}

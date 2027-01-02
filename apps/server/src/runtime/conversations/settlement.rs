//! Review exactly the family that organization would move. Never fetch or update a ref.
use crate::runtime::{
    Data, Duration, Hub, Result, github, tracked,
    workspace::{checkout_changes, checkout_root, git},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path};
use tokio::time::{Instant, timeout, timeout_at};
use tuki_protocol::{
    GithubItem, GithubKind, Settlement, SettlementPull, SettlementRepository, SettlementTask,
    ThreadImpact, ThreadOrganization,
};

struct ClosedPull {
    state: String,
    at: u64,
    head: String,
    branch: String,
    base: String,
    covers: Vec<String>,
}
type ClosedPulls = BTreeMap<(String, String), ClosedPull>;

fn needs_review(evidence: &Settlement, remote_work: bool, merged: Option<&ClosedPull>) -> bool {
    evidence.unknown
        || !evidence.tasks.is_empty()
        || remote_work
        || !evidence.pulls.is_empty()
        || evidence.repositories.iter().any(|r| {
            r.dirty != Some(false)
                || match r.ahead {
                    None => true,
                    Some(0) => false,
                    Some(_) => !merged.is_some_and(|pr| pr.covers.contains(&r.thread_id)),
                }
        })
}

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
    closed: ClosedPulls,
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
    pub(in crate::runtime) async fn settlement(
        &self,
        id: &str,
        restricted: bool,
    ) -> Result<(tokio::sync::MutexGuard<'_, Data>, ThreadImpact)> {
        let (data, impact, _) = self.review_settlement(id, restricted).await?;
        Ok((data, impact))
    }

    async fn review_settlement(
        &self,
        id: &str,
        restricted: bool,
    ) -> Result<(tokio::sync::MutexGuard<'_, Data>, ThreadImpact, ClosedPulls)> {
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
        evidence.needs_review = needs_review(&evidence, impact.remote_tasks > 0, None);
        review.digest.update(serde_json::to_vec(&evidence)?);
        evidence.revision = URL_SAFE_NO_PAD.encode(review.digest.finalize());
        impact.settlement = Some(evidence);
        Ok((data, impact, review.closed))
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
                let item = github::linked_pull(&repo, &id).await?;
                if github::origin(path).await? != repo {
                    return Err("Origin changed".into());
                }
                Result::Ok(item)
            };
            match timeout_at(deadline, check).await {
                Ok(Ok((item, _))) if item.state == "open" => self.record(repo, item),
                Ok(Ok((item, at))) if matches!(item.state.as_str(), "merged" | "closed") => {
                    if let Some(at) = at {
                        self.closed.insert(
                            (repo, id),
                            ClosedPull {
                                state: item.state,
                                at,
                                head: item.head,
                                branch: item.branch,
                                base: item.base,
                                covers: Vec::new(),
                            },
                        );
                    }
                }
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
        let changed = status
            .split('\0')
            .any(|line| !line.is_empty() && !line.starts_with("# "));
        let changes = checkout_changes(&checkout_root(path).await?, changed)
            .await
            .ok();
        self.digest.update(serde_json::to_vec(&changes)?);
        row.dirty = changes.map(|state| state.dirty());
        let branch = status
            .split('\0')
            .find_map(|line| line.strip_prefix("# branch.head "))
            .ok_or("Missing branch")?;
        let mut needs_tracking_base = false;
        let mut remote = String::from("origin");
        let base = if let Some(checked) = &comparison {
            if branch != checked.branch || github::origin(root).await? != checked.repo {
                return Err("Checkout changed during review.".into());
            }
            self.digest.update(checked.repo.as_bytes());
            checked.base.clone()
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
            row.target = Some(name.clone());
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
            // Local refs can still predate an offline merge. Only the exact linked
            // head on this branch and base accounts for those commits.
            if let Some(checked) = &comparison {
                for ((repo, _), pull) in &mut self.closed {
                    if pull.state == "merged"
                        && repo == &checked.repo
                        && pull.branch == branch
                        && pull.head == head
                        && (name == pull.base || name == format!("origin/{}", pull.base))
                    {
                        pull.covers.push(row.thread_id.clone());
                    }
                }
            }
            break;
        }
        if needs_tracking_base && row.ahead.is_none() {
            self.unavailable("Fetch the remote base branch to compare local commits.");
        }
        Ok(true)
    }
}

const DAY: u64 = 86_400_000;

impl Data {
    fn idle_days(&self) -> Option<u64> {
        self.preferences["settleIdleDays"]
            .as_u64()
            .filter(|d| (1..=3650).contains(d))
    }

    fn settle_after(&self, t: &super::Thread) -> u64 {
        let fields = &t.meta.fields;
        let wake = self
            .folder(&t.meta.workspace)
            .and_then(|f| f.id.as_ref())
            .and_then(|id| self.preferences["projectSnoozes"][id]["at"].as_u64());
        fields["updated"]
            .as_u64()
            .unwrap_or_default()
            .max(fields["settleAfter"].as_u64().unwrap_or_default())
            .max(wake.unwrap_or_default())
    }

    fn idle_reason(&self, id: &str, at: u64) -> Option<String> {
        let t = self.threads.get(id)?;
        let fields = &t.meta.fields;
        let updated = self.settle_after(t);
        let agent = fields["agentUpdatedAt"]
            .as_str()
            .and_then(|date| date.parse::<jiff::Timestamp>().ok())
            .and_then(|stamp| u64::try_from(stamp.as_millisecond()).ok())
            .unwrap_or_default();
        let elapsed = at.saturating_sub(updated.max(agent)) / DAY;
        (updated > 0 && elapsed >= self.idle_days()?).then(|| {
            format!(
                "Idle for {elapsed} day{}",
                if elapsed == 1 { "" } else { "s" }
            )
        })
    }

    fn auto_candidate(&self, id: &str, at: u64) -> bool {
        self.threads.get(id).is_some_and(|t| {
            let f = &t.meta.fields;
            t.composer.is_none()
                && f["archived"] != true
                && f["sideChat"] != true
                && f["pinned"] != true
                && f["neverSettle"] != true
                && f["organization"].is_null()
                && !self.project_snoozed(&t.meta.workspace)
                && !t.active_or_waiting()
                && !t.has_pending_work()
                && (self.idle_reason(id, at).is_some()
                    || (self.preferences["settleClosedPulls"] == true
                        && github::links(t).is_ok_and(|links| {
                            links.iter().any(|link| link.kind == GithubKind::Pull)
                        })))
        })
    }

    fn auto_targets(&self, id: &str) -> Result<Option<Vec<String>>> {
        let ids = self.organization_ids(id, &ThreadOrganization::Settled)?;
        // Check every affected conversation, including descendants, again after Git review.
        if self.schedules.values().any(|task| {
            task.enabled
                && task
                    .spec
                    .thread_id
                    .as_ref()
                    .is_some_and(|thread| ids.contains(thread))
        }) {
            return Ok(None);
        }
        let jobs = self.jobs.thread_ids();
        for t in self.threads.values().filter(|t| {
            ids.contains(&t.meta.id)
                || (t.meta.fields["sideChat"] == true
                    && t.meta.fields["parentId"]
                        .as_str()
                        .is_some_and(|p| ids.iter().any(|key| key == p)))
        }) {
            // The manual review only samples moving workspace roots. A link
            // to another checkout cannot establish that checkout is clean.
            for link in github::links(t)? {
                if link.kind == GithubKind::Pull && link.tracked_id.is_some() {
                    let root = self.repository_root(&t.meta.id, link.tracked_id.as_deref())?;
                    if !ids
                        .iter()
                        .any(|key| self.threads[key].meta.workspace == root)
                    {
                        return Ok(None);
                    }
                }
            }
            let f = &t.meta.fields;
            if f["neverSettle"] == true
                || f["pinned"] == true
                || !f["organization"].is_null()
                || self.project_snoozed(&t.meta.workspace)
                || t.active_or_waiting()
                || t.has_pending_work()
                || jobs.contains(&t.meta.id)
                || self.action_in_use(Path::new(&t.meta.workspace))
            {
                return Ok(None);
            }
        }
        Ok(Some(ids))
    }
}

impl Hub {
    async fn auto_settle(&self, id: &str) -> Result<()> {
        {
            let data = self.data.lock().await;
            if !data.auto_candidate(id, crate::runtime::now()) || data.auto_targets(id)?.is_none() {
                return Ok(());
            }
        }
        let (mut data, impact, closed) = self.review_settlement(id, false).await?;
        let now = crate::runtime::now();
        let Some(review) = impact.settlement else {
            return Ok(());
        };
        if !data.auto_candidate(id, now) {
            return Ok(());
        }
        let Some(ids) = data.auto_targets(id)? else {
            return Ok(());
        };
        let t = &data.threads[id];
        let mut reason = if review.needs_review {
            None
        } else {
            data.idle_reason(id, now)
        };
        if data.preferences["settleClosedPulls"] == true {
            for link in github::links(t)? {
                if link.kind != GithubKind::Pull {
                    continue;
                }
                if let Some(pull) = closed.get(&(link.repo, link.id.clone())) {
                    let last = data.settle_after(t);
                    if pull.at > last
                        && pull.at <= now
                        && !needs_review(&review, impact.remote_tasks > 0, Some(pull))
                    {
                        reason = Some(format!("PR #{} {}", link.id, pull.state));
                        break;
                    }
                }
            }
        }
        let Some(reason) = reason else {
            return Ok(());
        };
        let changes = ids
            .into_iter()
            .map(|key| {
                let parent = (key != id).then(|| &data.threads[&key].meta.fields["parentId"]);
                let fields = serde_json::json!({
                    "organization": ThreadOrganization::Settled,
                    "organizedWith": parent,
                    "settledReason": reason,
                });
                (key, fields)
            })
            .collect();
        data.update_thread_fields(&self.store, changes).await?;
        self.notify();
        Ok(())
    }

    pub(in crate::runtime) fn start_auto_settlement(self: &std::sync::Arc<Self>) {
        let weak = std::sync::Arc::downgrade(self);
        let mut shutdown = self.app.shutdown.clone();
        tokio::spawn(async move {
            let mut delay = Duration::from_secs(4);
            loop {
                tokio::select! {
                    _ = shutdown.wait_for(|stop|*stop) => break,
                    _ = tokio::time::sleep(delay) => {}
                }
                delay = Duration::from_secs(300);
                let Some(hub) = weak.upgrade() else { break };
                let mut candidates = {
                    let data = hub.data.lock().await;
                    if data.idle_days().is_none() && data.preferences["settleClosedPulls"] != true {
                        continue;
                    }
                    let at = crate::runtime::now();
                    data.threads
                        .keys()
                        .filter(|id| data.auto_candidate(id, at))
                        .map(|id| (data.threads[id].meta.fields["updated"].as_u64(), id.clone()))
                        .collect::<Vec<_>>()
                };
                // Review the oldest work first without holding the workspace lock.
                candidates.sort_unstable();
                for (_, id) in candidates {
                    if *shutdown.borrow() {
                        return;
                    }
                    // Errors, timeouts and stale reviews leave the conversation active.
                    let _ = hub.auto_settle(&id).await;
                }
            }
        });
    }
}

use super::{
    Arc, Duration, GithubLink, HashMap, Hub, Pull, Result, Store, Thread, cli, json, read, tracked,
    uuid,
};

pub(in crate::runtime) fn links(t: &Thread) -> Result<Vec<GithubLink>> {
    let value = &t.meta.fields["githubLinks"];
    if value.is_null() {
        return Ok(Vec::new());
    }
    Ok(serde_json::from_value(value.clone())?)
}

pub(super) async fn save(thread: &mut Thread, store: &Store, links: &[GithubLink]) -> Result<()> {
    let old = std::mem::replace(&mut thread.meta.fields["githubLinks"], json!(links));
    if let Err(error) = thread.save(store).await {
        thread.meta.fields["githubLinks"] = old;
        return Err(error);
    }
    Ok(())
}

impl Hub {
    pub(in crate::runtime) fn start_github_watches(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        let mut shutdown = self.app.shutdown.clone();
        tokio::spawn(async move {
            let mut interval = Duration::from_secs(5);
            loop {
                tokio::select! {
                    _=shutdown.wait_for(|stop|*stop)=>break,
                    _=tokio::time::sleep(interval)=>{}
                }
                let Some(hub) = weak.upgrade() else { break };
                interval = Duration::from_secs(90);
                let mut targets = HashMap::<_, Vec<_>>::new();
                {
                    let data = hub.data.lock().await;
                    for thread in data
                        .threads
                        .values()
                        .filter(|t| t.meta.fields["archived"] != true)
                    {
                        for link in links(thread)
                            .unwrap_or_default()
                            .into_iter()
                            .filter(|l| l.watching && l.kind == Pull)
                        {
                            let Ok(root) =
                                data.repository_root(&thread.id(), link.tracked_id.as_deref())
                            else {
                                continue;
                            };
                            targets
                                .entry((root.to_owned(), link.repo, link.id))
                                .or_default()
                                .push((thread.id(), link.revision, link.tracked_id));
                        }
                    }
                }
                for ((root, repo, id), threads) in targets {
                    if *shutdown.borrow() {
                        return;
                    }
                    if threads.iter().any(|(_, _, tracked)| tracked.is_some())
                        && tracked::validate_repository(&root).await.is_err()
                    {
                        continue;
                    }
                    if cli::origin(&root).await.as_deref().ok() != Some(repo.as_str()) {
                        continue;
                    }
                    let item = read::current(&repo, Pull, &id).await.ok();
                    let status = match &item {
                        Some(item) if item.state == "open" => {
                            match read::checks(&repo, &item.head).await {
                                Ok(checks) => summary(&checks),
                                Err(_) => "checks unavailable".into(),
                            }
                        }
                        Some(item) => item.state.clone(),
                        None => "pull request unavailable".into(),
                    };
                    let mut d = hub.data.lock().await;
                    for (thread_id, revision, tracked_id) in threads {
                        if d.repository_root(&thread_id, tracked_id.as_deref()).ok()
                            != Some(root.as_str())
                        {
                            continue;
                        }
                        let Some(t) = d.threads.get_mut(&thread_id) else {
                            continue;
                        };
                        if t.meta.fields["archived"] == true {
                            continue;
                        }
                        let Ok(mut current) = links(t) else { continue };
                        let Some(link) = current
                            .iter_mut()
                            .find(|l| l.revision == revision && l.watching)
                        else {
                            continue;
                        };
                        if link.status == status
                            && item.as_ref().is_none_or(|i| link.title == i.title)
                        {
                            continue;
                        }
                        link.status.clone_from(&status);
                        if let Some(item) = &item {
                            link.title.clone_from(&item.title);
                        }
                        let unread = std::mem::replace(&mut t.meta.fields["unread"], json!(true));
                        if save(t, &hub.store, &current).await.is_ok() {
                            t.organization_revision = uuid();
                            d.resource_revision = uuid();
                            hub.notify();
                        } else {
                            t.meta.fields["unread"] = unread;
                        }
                    }
                }
            }
        });
    }
}

fn summary(checks: &[read::Check]) -> String {
    if checks.is_empty() {
        return "no checks".into();
    }
    let mut failed = 0;
    let mut pending = 0;
    let mut incomplete = None;
    for check in checks {
        match check.status.as_str() {
            "error" | "failure" | "timed_out" | "cancelled" | "action_required"
            | "startup_failure" => failed += 1,
            "success" | "neutral" | "skipped" => {}
            "not displayed" => incomplete = Some("partial checks"),
            "unknown" => incomplete = Some("checks unavailable"),
            _ => pending += 1,
        }
    }
    if failed > 0 {
        format!("{failed} failed")
    } else if let Some(label) = incomplete {
        if pending > 0 {
            format!("{pending} pending ({label})")
        } else {
            label.into()
        }
    } else if pending == 0 {
        "checks passed".into()
    } else {
        format!("{pending} pending")
    }
}

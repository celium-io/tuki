use super::{GithubLink, Hub, Pull, Thread, cli, json, read, uuid, watch, workspace};

fn key(tracked: Option<&str>, repo: &str, number: &str) -> serde_json::Value {
    json!([tracked, repo, number])
}

pub(super) fn dismiss(
    t: &mut Thread,
    tracked: Option<&str>,
    repo: &str,
    number: &str,
    removed: bool,
) {
    let value = &mut t.meta.fields["dismissedPulls"];
    if !value.is_array() {
        *value = json!([]);
    }
    let entries = value.as_array_mut().expect("dismissed pull list");
    let target = key(tracked, repo, number);
    entries.retain(|v| v != &target);
    if removed {
        if entries.len() >= 256 {
            entries.remove(0);
        }
        entries.push(target);
    }
}

impl Hub {
    pub(super) async fn link_branch(
        &self,
        id: &str,
        tracked: Option<&str>,
        root: &str,
        repo: &str,
    ) {
        let path = std::path::Path::new(root);
        let Ok(branch) = workspace::git(path, &["branch", "--show-current"]).await else {
            return;
        };
        if branch.trim().is_empty() {
            return;
        }
        let Ok(pulls) = read::branch_pulls(repo, branch.trim_end()).await else {
            return;
        };
        let [pull] = pulls.as_slice() else { return };
        if workspace::git(path, &["branch", "--show-current"])
            .await
            .ok()
            != Some(branch)
            || cli::origin(root).await.as_deref().ok() != Some(repo)
        {
            return;
        }
        self.link_created(id, tracked, root, repo, &pull.id, &pull.title)
            .await;
    }

    pub(super) async fn link_created(
        &self,
        id: &str,
        tracked: Option<&str>,
        root: &str,
        repo: &str,
        number: &str,
        title: &str,
    ) {
        let mut d = self.data.lock().await;
        if d.repository_root(id, tracked).ok() != Some(root) {
            return;
        }
        let Some(t) = d.threads.get_mut(id) else {
            return;
        };
        let Ok(mut links) = watch::links(t) else {
            return;
        };
        if links.len() >= 30
            || links.iter().any(|l| {
                l.kind == Pull
                    && l.tracked_id.as_deref() == tracked
                    && l.repo == repo
                    && l.id == number
            })
            || t.meta.fields["dismissedPulls"]
                .as_array()
                .is_some_and(|items| items.contains(&key(tracked, repo, number)))
        {
            return;
        }
        links.push(GithubLink {
            tracked_id: tracked.map(str::to_owned),
            repo: repo.into(),
            kind: Pull,
            id: number.into(),
            title: title.into(),
            revision: uuid(),
            watching: false,
            pull_status: None,
            status: "open".into(),
        });
        if watch::save(t, &self.store, &links).await.is_ok() {
            d.resource_revision = uuid();
            self.notify();
        }
    }
}

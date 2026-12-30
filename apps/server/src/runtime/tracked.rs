//! Membership is a viewer convenience. It never extends an agent's session grant.
use super::{Data, Hub, Result, json, uuid, workspace};
use std::path::Path;
use tuki_protocol::{RepositoryTarget, TrackedRepository};

const STALE: &str = "Tracked repository changed. Select the folder again.";

impl Data {
    pub(super) fn project_owner(&self, id: &str) -> Result<&str> {
        let thread = self
            .threads
            .get(id)
            .filter(|t| t.meta.fields["archived"] != true && t.meta.fields["sideChat"] != true)
            .ok_or("Select an active main conversation.")?;
        self.check(&thread.meta.workspace)?;
        Ok(&thread.meta.workspace)
    }

    pub(super) fn repository_root<'a>(
        &'a self,
        thread: &str,
        tracked: Option<&str>,
    ) -> Result<&'a str> {
        let project = self.project_owner(thread)?;
        self.check_project(project)?;
        let Some(id) = tracked else {
            return Ok(project);
        };
        let root = self.preferences["trackedRepositories"][project]
            .as_array()
            .and_then(|rows| rows.iter().find(|row| row["id"] == id))
            .and_then(|row| row["path"].as_str())
            .ok_or(STALE)?;
        self.check_project(root)?;
        Ok(root)
    }

    pub(super) fn check_target(&self, root: &str, target: Option<&RepositoryTarget>) -> Result<()> {
        if let Some(t) = target
            && self.repository_root(&t.thread_id, Some(&t.id))? != root
        {
            return Err(STALE.into());
        }
        self.check(root)
    }

    pub(super) fn check_owner(&self, selected: &str, thread: &str, project: &str) -> Result<()> {
        self.check_project(project)?;
        if selected != thread || self.project_owner(thread)? != project {
            return Err("Select this project's conversation first.".into());
        }
        Ok(())
    }
}

pub(super) enum Membership {
    Track(String),
    Untrack(String),
}

async fn direct_folder(root: &str) -> Result<()> {
    let path = Path::new(root);
    let real = tokio::fs::canonicalize(path).await.map_err(|_| STALE)?;
    let native = real.to_str().ok_or(STALE)?;
    let native = if cfg!(windows) {
        native.strip_prefix(r"\\?\").unwrap_or(native)
    } else {
        native
    };
    if Path::new(native) != path {
        return Err("Choose a folder without aliases.".into());
    }
    Ok(())
}

pub(super) async fn validate_repository(root: &str) -> Result<()> {
    direct_folder(root).await?;
    if !workspace::git(Path::new(root), &["rev-parse", "--show-prefix"])
        .await
        .is_ok_and(|s| s.trim_end_matches(['\r', '\n']).is_empty())
    {
        return Err("Choose the root of a Git repository without aliases.".into());
    }
    Ok(())
}

impl Hub {
    pub(super) async fn tracked_draft(
        &self,
        selected: &str,
        thread: &str,
        tracked: &str,
    ) -> Result<tokio::sync::MutexGuard<'_, Data>> {
        let data = self.data.lock().await;
        let project = data.project_owner(thread)?.to_owned();
        let root = data.repository_root(thread, Some(tracked))?.to_owned();
        drop(data);
        // An agent resolves ".." from its physical working directory.
        direct_folder(&project).await?;
        direct_folder(&root).await?;
        let data = self.data.lock().await;
        data.check_owner(selected, thread, &project)?;
        if data.repository_root(thread, Some(tracked))? != root {
            return Err(STALE.into());
        }
        Ok(data)
    }

    pub(super) async fn membership(
        &self,
        selected: &str,
        thread: &str,
        project: &str,
        change: Membership,
    ) -> Result<Vec<TrackedRepository>> {
        if let Membership::Track(path) = &change {
            {
                let d = self.data.lock().await;
                d.check_owner(selected, thread, project)?;
                d.check_project(path)?;
            }
            validate_repository(path).await?;
            if tokio::fs::canonicalize(project).await? == tokio::fs::canonicalize(path).await? {
                return Err("The main folder is already included.".into());
            }
        }
        let mut d = self.data.lock().await;
        d.check_owner(selected, thread, project)?;
        let mut prefs = d.preferences.clone();
        let group = &mut prefs["trackedRepositories"][project];
        let mut rows: Vec<TrackedRepository> = if group.is_null() {
            vec![]
        } else {
            serde_json::from_value(group.clone())?
        };
        match change {
            Membership::Track(path) => {
                d.check_project(&path)?;
                if rows.len() >= 32 || rows.iter().any(|repo| repo.path == path) {
                    return Err("Choose a different folder or remove a tracked repository.".into());
                }
                rows.push(TrackedRepository { id: uuid(), path });
            }
            Membership::Untrack(id) => {
                let index = rows.iter().position(|repo| repo.id == id).ok_or(STALE)?;
                rows.remove(index);
            }
        }
        *group = json!(rows);
        d.save_preferences(&self.store, prefs).await?;
        self.notify();
        Ok(rows)
    }

    pub(super) async fn validate_target(
        &self,
        selected: &str,
        root: &str,
        target: Option<&RepositoryTarget>,
    ) -> Result<()> {
        if let Some(t) = target
            && selected != t.thread_id
        {
            return Err(STALE.into());
        }
        self.data.lock().await.check_target(root, target)?;
        if target.is_some() {
            validate_repository(root).await?;
            self.data.lock().await.check_target(root, target)?;
        }
        Ok(())
    }
}

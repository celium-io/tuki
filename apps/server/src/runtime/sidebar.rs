//! Sidebar ordering is independent of project registration and conversation activity.
use super::{Data, Result, Store, Thread, json, uuid};
use std::collections::{HashMap, HashSet};
use tuki_protocol::{ProjectFolder, SidebarChange, SidebarLayout};

const STALE: &str = "Sidebar changed. Check the order and try again.";

fn distinct(ids: &[String]) -> bool {
    ids.len() <= 10_000
        && ids.iter().all(|id| !id.is_empty() && id.len() <= 256)
        && ids.iter().collect::<HashSet<_>>().len() == ids.len()
}

pub(super) fn validate(layout: &SidebarLayout) -> Result<()> {
    if !distinct(&layout.projects) || layout.revision.len() > 64 {
        return Err("Invalid sidebar layout.".into());
    }
    Ok(())
}

fn check_order(ids: &[String], expected: impl Iterator<Item = String>) -> Result<()> {
    let expected: HashSet<_> = expected.collect();
    if ids.len() < 2
        || !distinct(ids)
        || ids.len() != expected.len()
        || ids.iter().any(|id| !expected.contains(id))
    {
        return Err(STALE.into());
    }
    Ok(())
}

fn movable(t: &Thread) -> bool {
    t.composer.is_none() && t.meta.fields["sideChat"] != true && t.meta.fields["archived"] != true
}

impl Data {
    fn saved_sidebar(&self) -> Result<SidebarLayout> {
        let Some(value) = self.preferences.get("sidebar") else {
            return Ok(Default::default());
        };
        let layout = serde_json::from_value(value.clone())?;
        validate(&layout)?;
        Ok(layout)
    }

    pub(super) fn sidebar_for(&self, folders: &[&ProjectFolder], _phone: bool) -> SidebarLayout {
        let mut layout = self.saved_sidebar().unwrap_or_default();
        let ranks: HashMap<_, _> = layout
            .projects
            .iter()
            .enumerate()
            .map(|(i, id)| (id, i))
            .collect();
        let mut projects: Vec<_> = folders
            .iter()
            .filter(|f| f.primary)
            .filter_map(|f| f.id.clone())
            .collect();
        if !ranks.is_empty() {
            projects.sort_by_key(|id| ranks.get(id).copied().unwrap_or(usize::MAX));
        }
        layout.revision.clone_from(&self.sidebar_revision);
        layout.projects = projects;
        layout
    }

    fn pin_peers<'a>(&'a self, t: &'a Thread, archived: bool) -> impl Iterator<Item = &'a Thread> {
        let owner = move |thread: &Thread| {
            self.folder(&thread.meta.workspace)
                .and_then(|f| f.id.as_deref())
        };
        let project = owner(t);
        self.threads.values().filter(move |peer| {
            (movable(peer) || (archived && peer.meta.fields["archived"] == true))
                && peer.meta.fields["pinned"] == true
                && peer.meta.fields["parentId"] == t.meta.fields["parentId"]
                && owner(peer) == project
        })
    }

    pub(super) async fn set_pin(&mut self, store: &Store, id: &str, pinned: bool) -> Result<()> {
        let t = self.threads.get(id).ok_or(STALE)?;
        if (t.meta.fields["pinned"] == true) == pinned {
            return Ok(());
        }
        let rank = if pinned {
            self.pin_peers(t, true)
                .filter_map(|peer| peer.meta.fields["pinRank"].as_u64())
                .max()
                .map(|n| n + 1)
        } else {
            None
        };
        let thread = self.thread(id)?;
        let previous = thread.meta.fields.clone();
        thread.meta.fields["pinned"] = json!(pinned);
        if let Some(rank) = rank {
            thread.meta.fields["pinRank"] = json!(rank);
        } else {
            thread
                .meta
                .fields
                .as_object_mut()
                .unwrap()
                .remove("pinRank");
        }
        if let Err(error) = thread.save(store).await {
            thread.meta.fields = previous;
            return Err(error);
        }
        thread.organization_revision = uuid();
        self.sidebar_revision = uuid();
        Ok(())
    }

    pub(super) async fn change_sidebar(
        &mut self,
        store: &Store,
        revision: &str,
        change: SidebarChange,
    ) -> Result<()> {
        let mut layout = self.saved_sidebar()?;
        if revision != self.sidebar_revision {
            return Err(STALE.into());
        }
        let mut fields = Vec::new();
        match change {
            SidebarChange::OrderProjects { ids } => {
                let (_, folders) = self.visible_projects(|_| false);
                check_order(
                    &ids,
                    folders
                        .into_iter()
                        .filter(|f| f.primary)
                        .filter_map(|f| f.id.clone()),
                )?;
                layout.projects = ids;
            }
            SidebarChange::OrderPins { ids } => {
                let t = ids
                    .first()
                    .and_then(|id| self.threads.get(id))
                    .ok_or(STALE)?;
                check_order(&ids, self.pin_peers(t, false).map(Thread::id))?;
                fields = ids
                    .into_iter()
                    .enumerate()
                    .map(|(i, id)| (id, json!({"pinRank": i})))
                    .collect();
            }
        }
        layout.revision.clear();
        validate(&layout)?;
        let mut prefs = self.preferences.clone();
        prefs["sidebar"] = json!(layout);
        self.commit_thread_fields(store, fields, Some(prefs))
            .await?;
        self.sidebar_revision = uuid();
        Ok(())
    }
}

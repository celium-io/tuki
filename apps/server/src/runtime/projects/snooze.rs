use crate::runtime::{Data, Result, Store, history::MAX_WAKE_TIME, json, now};
use tuki_protocol::{ProjectSnooze, ProjectSnoozeChange};

impl Data {
    pub(in crate::runtime) fn project_snoozed(&self, root: &str) -> bool {
        self.preferences["projectSnoozes"].is_object()
            && self
                .folder(root)
                .and_then(|f| f.id.as_deref())
                .is_some_and(|id| self.preferences["projectSnoozes"][id]["type"] == "snoozed")
    }

    pub(in crate::runtime) async fn set_project_snooze(
        &mut self,
        store: &Store,
        id: &str,
        revision: &str,
        change: ProjectSnoozeChange,
    ) -> Result<()> {
        if revision != self.resource_revision || self.project_by_id(id).is_none() {
            return Err("Project changed. Open its menu again.".into());
        }
        let mut prefs = self.preferences.clone();
        match change {
            ProjectSnoozeChange::Wake => {
                // Keep the wake time for automatic settlement even after dismissal.
                let row = &mut prefs["projectSnoozes"][id];
                let at = match row["type"].as_str() {
                    Some("snoozed") => now(),
                    Some("woke") => row["at"].as_u64().ok_or("Invalid wake time")?,
                    _ => return Ok(()),
                };
                *row = json!({ "at": at });
            }
            ProjectSnoozeChange::Snooze { until } => {
                if until.is_some_and(|at| at <= now() || at > MAX_WAKE_TIME) {
                    return Err("Choose a future wake time.".into());
                }
                prefs["projectSnoozes"][id] = json!(ProjectSnooze::Snoozed { until });
            }
        }
        self.save_preferences(store, prefs).await?;
        Ok(())
    }

    pub(in crate::runtime) async fn wake_projects(
        &mut self,
        store: &Store,
        now: u64,
    ) -> Result<bool> {
        let Some(rows) = self.preferences["projectSnoozes"].as_object() else {
            return Ok(false);
        };
        let mut changed = None;
        for (id, row) in rows {
            if let Some(at) = row["until"].as_u64().filter(|at| *at <= now) {
                let prefs = changed.get_or_insert_with(|| self.preferences.clone());
                prefs["projectSnoozes"][id] = json!(ProjectSnooze::Woke { at });
            }
        }
        let Some(prefs) = changed else {
            return Ok(false);
        };
        self.save_preferences(store, prefs).await?;
        Ok(true)
    }
}

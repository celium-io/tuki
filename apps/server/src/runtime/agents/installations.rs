//! A registry entry has a fresh revision after every edit. Only retired managed
//! installations may be deleted. Older registrations can point outside Tuki.
use crate::runtime::{
    Data, ForgetRetiredAgent, Hub, Result, RetireCandidate, RetiredAgents, SaveAgent, Store,
    UninstallAgent, Value, json, uuid, workflows,
};
use std::path::Path;
use tokio::fs;

/// Whether a provider is this agent or account. An agent includes all its accounts.
pub(in crate::runtime) fn runs(provider: &str, id: &str) -> bool {
    provider == id || tuki_protocol::agent_of(provider) == id
}

impl Data {
    fn check_agent(&self, id: &str, revision: Option<&str>) -> Result<()> {
        if self.configured.contains(&id) {
            return Err("This provider is configured by the host.".into());
        }
        if !tuki_protocol::valid_agent_id(id) {
            return Err("Choose an installed registry agent.".into());
        }
        let current = &self.agents[id];
        if current["revision"].as_str() != revision || current.is_null() != revision.is_none() {
            return Err(
                "This installation changed. Review the current version and try again.".into(),
            );
        }
        Ok(())
    }

    pub(in crate::runtime) fn agent_in_use(&self, id: &str) -> bool {
        self.app_agent_in_use(id)
            || self
                .threads
                .values()
                .any(|t| runs(&t.meta.provider, id) && t.live.is_some())
    }

    fn check_disconnected(&self, id: &str) -> Result<()> {
        if self.agent_in_use(id) {
            return Err("Disconnect this agent's live conversations first.".into());
        }
        Ok(())
    }

    async fn save_installation(
        &mut self,
        store: &Store,
        id: String,
        mut agent: Value,
    ) -> Result<()> {
        agent["revision"] = json!(uuid());
        store
            .run(SaveAgent {
                id: id.clone(),
                agent: agent.clone(),
            })
            .await?;
        self.models.forget_provider(&id);
        self.agents[&id] = agent;
        self.apps_revision = uuid();
        Ok(())
    }
}

impl Hub {
    pub(in crate::runtime) async fn enable_agent(
        &self,
        id: String,
        revision: String,
        enabled: bool,
    ) -> Result<Value> {
        let mut d = self.data.lock().await;
        d.check_agent(&id, Some(&revision))?;
        let mut current = d.agents[&id].clone();
        if current["enabled"] == enabled {
            return Ok(d.installed());
        }
        if !enabled && d.app_agent_in_use(&id) {
            return Err("Stop the active app request before disabling this agent.".into());
        }
        if !enabled
            && d.workflows
                .values()
                .any(|w| w.enabled && workflows::uses_agent(w, &id))
        {
            return Err("Pause this agent's workflow triggers before disabling it.".into());
        }
        if !enabled
            && d.schedules
                .values()
                .any(|task| task.enabled && runs(&task.spec.provider, &id))
        {
            return Err("Pause this agent's scheduled tasks before disabling it.".into());
        }
        current["enabled"] = json!(enabled);
        d.save_installation(&self.store, id.clone(), current)
            .await?;
        if !enabled {
            for t in d
                .threads
                .values_mut()
                .filter(|t| runs(&t.meta.provider, &id) && !t.busy_including_scheduled_work())
            {
                t.disconnect();
            }
        }
        self.notify();
        Ok(d.installed())
    }

    pub(in crate::runtime) async fn install_agent(
        &self,
        id: String,
        revision: Option<String>,
        mut agent: Value,
    ) -> Result<Value> {
        if !agent["name"].is_string()
            || !agent["version"].is_string()
            || !agent["command"]
                .as_array()
                .is_some_and(|args| !args.is_empty() && args.iter().all(Value::is_string))
            || (!agent["installId"].is_null()
                && agent["installId"].as_str().is_none_or(|v| {
                    !uuid::Uuid::parse_str(v).is_ok_and(|uuid| uuid.to_string() == v)
                }))
        {
            return Err("Invalid agent installation.".into());
        }
        let mut d = self.data.lock().await;
        if let Err(error) = d
            .check_agent(&id, revision.as_deref())
            .and_then(|()| d.check_disconnected(&id))
        {
            // An install may finish after another viewer has changed the agent.
            // Keep only genuinely unregistered candidates eligible for cleanup.
            if let Some(key) = agent["installId"].as_str() {
                self.store
                    .run(RetireCandidate {
                        id,
                        install_id: key.to_owned(),
                    })
                    .await?;
            }
            return Err(error);
        }
        // An update must never silently re-enable a disabled agent.
        agent["enabled"] = json!(d.agents[&id]["enabled"].as_bool().unwrap_or(true));
        d.save_installation(&self.store, id, agent).await?;
        self.notify();
        Ok(d.installed())
    }

    pub(in crate::runtime) async fn uninstall_agent(
        &self,
        id: String,
        revision: String,
    ) -> Result<Value> {
        let mut d = self.data.lock().await;
        d.check_agent(&id, Some(&revision))?;
        d.check_disconnected(&id)?;
        if d.saved_workflows().any(|w| workflows::uses_agent(w, &id)) {
            return Err("Remove workflows that use this agent first.".into());
        }
        if d.saved_schedules().any(|s| runs(&s.spec.provider, &id)) {
            return Err("Choose another agent for this agent's scheduled tasks first.".into());
        }
        let prefs = d.preferences_without(|provider| runs(provider, &id));
        self.store
            .run(UninstallAgent {
                id: id.clone(),
                preferences: prefs.clone(),
            })
            .await?;
        d.apply_preferences(prefs);
        d.models.forget_provider(&id);
        d.accounts.retain(|(provider, _), _| !runs(provider, &id));
        d.agents
            .as_object_mut()
            .expect("registered agent")
            .remove(&id);
        d.apps_revision = uuid();
        self.notify();
        Ok(d.installed())
    }

    pub(in crate::runtime) async fn clean_agent_files(&self) -> Result<tuki_protocol::Cleanup> {
        let profile = crate::paths::get()
            .data
            .as_deref()
            .ok_or("Missing profile directory.")?;
        let retired: Vec<(String, String)> =
            serde_json::from_value(self.store.run(RetiredAgents).await?)?;
        let mut removed = 0;
        let mut retained = 0;
        for (install_id, provider) in retired {
            if remove_retired(profile, &install_id, &provider)
                .await
                .is_err()
            {
                retained += 1;
                continue;
            }
            self.store.run(ForgetRetiredAgent { install_id }).await?;
            removed += 1;
        }
        Ok(tuki_protocol::Cleanup { removed, retained })
    }
}

async fn remove_retired(profile: &Path, install_id: &str, provider: &str) -> Result<()> {
    let key = uuid::Uuid::parse_str(install_id)?.to_string();
    let root = fs::canonicalize(profile).await?.join("agents");
    let folder = root.join(&key);
    if !fs::try_exists(&folder).await? {
        return Ok(());
    }
    // Refuse directory junctions, symlinks and unmarked folders, even for a
    // valid-looking UUID. Never derive a deletion path from an executable.
    for path in [&root, &folder] {
        if !fs::symlink_metadata(path).await?.is_dir() || fs::canonicalize(path).await? != *path {
            return Err("Unexpected installation folder.".into());
        }
    }
    let marker = folder.join("install.json");
    if !fs::symlink_metadata(&marker).await?.is_file() || fs::metadata(&marker).await?.len() > 4096
    {
        return Err("Missing installation record.".into());
    }
    let manifest: Value = serde_json::from_slice(&fs::read(marker).await?)?;
    if manifest["installId"] != key || manifest["id"] != provider {
        return Err("Installation record mismatch.".into());
    }
    fs::remove_dir_all(folder).await?;
    Ok(())
}

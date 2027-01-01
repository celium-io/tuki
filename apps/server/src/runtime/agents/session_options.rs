//! Resolve advisory settings without opening a provider session or granting tools.
use super::installations::runs;
use crate::runtime::{
    Arc, Data, Duration, HashMap, Hub, PathBuf, Result, Thread, Value, agent_tools, json,
};
use crate::{agent::Purpose, session::Session};
use std::{collections::HashSet, time::Instant};

#[derive(Default)]
pub(in crate::runtime) struct ModelCatalog {
    entries: HashMap<(String, String), ModelList>,
    pub(in crate::runtime) generation: u64,
}

impl ModelCatalog {
    pub(in crate::runtime) fn forget_provider(&mut self, provider: &str) {
        self.entries.retain(|(_, id), _| !runs(id, provider));
        self.generation += 1;
    }
}

struct ModelList {
    revision: Value,
    loaded: Option<Instant>,
    options: Vec<tuki_protocol::ConfigOption>,
}

impl Thread {
    pub(in crate::runtime) fn setup_directories(&self) -> impl Iterator<Item = &str> {
        self.meta.fields["setup"]["directories"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
    }

    pub(in crate::runtime) fn check_setup(
        &self,
        target: &tuki_protocol::SetupTarget,
    ) -> Result<()> {
        if self.meta.provider != target.provider || self.meta.workspace != target.workspace {
            return Err("The thread or agent changed. Review setup and try again.".into());
        }
        if self.meta.fields["setupRevision"].as_str() != target.revision.as_deref() {
            return Err("Session settings changed. Reopen Session setup to review them.".into());
        }
        Ok(())
    }
}

impl Data {
    pub(in crate::runtime) fn observed_session(
        &self,
        workspace: &str,
        provider: &str,
        prefer: Option<&str>,
    ) -> Option<&Thread> {
        use tuki_protocol::ThreadStatus;
        self.threads
            .values()
            .filter(|t| {
                t.searchable_in(workspace)
                    && t.meta.provider == provider
                    && t.live.as_ref().is_some_and(|s| !s.is_closed())
                    && matches!(t.chat.status, ThreadStatus::Working | ThreadStatus::Ready)
            })
            .max_by_key(|t| {
                (
                    Some(t.meta.id.as_str()) == prefer,
                    t.meta.fields["updated"].as_u64(),
                )
            })
    }

    pub(in crate::runtime) fn cached_options(
        &self,
        workspace: &str,
        provider: &str,
    ) -> Option<&[tuki_protocol::ConfigOption]> {
        let list = self
            .models
            .entries
            .get(&(workspace.to_owned(), provider.to_owned()))?;
        (self.provider_revision(provider) == list.revision).then_some(&list.options)
    }

    pub(in crate::runtime) fn model_previews(&self, workspace: &str) -> Value {
        let mut providers = json!({});
        for ((root, provider), list) in &self.models.entries {
            if root == workspace
                && !list.options.is_empty()
                && self.provider_revision(provider) == list.revision
                && agent_tools::validate_provider(self, provider).is_ok()
            {
                providers[provider] = json!({"revision":list.revision, "options":list.options});
            }
        }
        json!({"workspace":workspace, "providers":providers})
    }

    pub(in crate::runtime) fn setup_directories(&self) -> impl Iterator<Item = &str> {
        self.threads
            .values()
            .chain(self.removed_threads())
            .flat_map(Thread::setup_directories)
    }

    pub(in crate::runtime) fn check_setup_removal(
        &self,
        affected: impl Fn(&str) -> bool,
    ) -> Result<()> {
        if self.setup_directories().any(affected) {
            return Err(
                "Remove this folder from Session setup in the threads that use it first.".into(),
            );
        }
        Ok(())
    }

    pub(in crate::runtime) fn check_directories(
        &self,
        root: &str,
        directories: &[String],
    ) -> Result<()> {
        self.check(root)?;
        let mut seen = HashSet::from([root]);
        for path in directories {
            self.check_project(path)?;
            if !std::path::Path::new(path).is_absolute() || !seen.insert(path) {
                return Err("Choose each additional folder only once.".into());
            }
        }
        Ok(())
    }
}

impl Hub {
    // The viewer socket handles commands in order. Only reserve a cache entry
    // here so slow adapter startup cannot block typing or sending a message.
    pub(in crate::runtime) async fn preload_models(
        self: &Arc<Self>,
        id: &str,
        provider: String,
    ) -> Result<()> {
        let mut d = self.data.lock().await;
        let t = d.threads.get(id).ok_or("Unknown thread")?;
        agent_tools::validate_provider(&d, &provider)?;
        let workspace = t.meta.workspace.clone();
        d.check(&workspace)?;
        if t.meta.fields["worktreeProposal"].is_object()
            || (t.meta.provider == provider && t.live.is_some())
        {
            return Ok(());
        }
        let revision = d.provider_revision(&provider);
        let key = (workspace, provider);
        let catalog = &mut d.models;
        if let Some(list) = catalog.entries.get(&key)
            && list.revision == revision
            && list
                .loaded
                .is_none_or(|at| at.elapsed() < Duration::from_secs(300))
        {
            return Ok(());
        }
        if catalog.entries.len() >= 64 && !catalog.entries.contains_key(&key) {
            let Some(oldest) = catalog
                .entries
                .iter()
                .filter_map(|(key, list)| Some((key, list.loaded?)))
                .min_by_key(|(_, time)| *time)
                .map(|(key, _)| key.clone())
            else {
                return Ok(());
            };
            catalog.entries.remove(&oldest);
        }
        catalog.entries.insert(
            key.clone(),
            ModelList {
                revision: revision.clone(),
                loaded: None,
                options: vec![],
            },
        );
        let hub = Arc::downgrade(self);
        tokio::spawn(async move {
            let Some(hub) = hub.upgrade() else { return };
            let Ok(_permit) = hub.model_reads.acquire().await else {
                return;
            };
            let current = |d: &Data| {
                d.models
                    .entries
                    .get(&key)
                    .is_some_and(|list| list.revision == revision)
                    && d.check(&key.0).is_ok()
                    && hub.available_provider(d, &key.1)
                    && d.provider_revision(&key.1) == revision
            };
            let options = if current(&*hub.data.lock().await) {
                hub.preview_options(&key.1, &key.0, &[])
                    .await
                    .ok()
                    .flatten()
                    .map(|preview| {
                        preview
                            .options
                            .into_iter()
                            .filter(|o| {
                                matches!(
                                    o.id.as_str(),
                                    "model"
                                        | "reasoning"
                                        | "reasoning_effort"
                                        | "thought_level"
                                        | "effort"
                                        | "fast"
                                )
                            })
                            .collect()
                    })
                    .unwrap_or_default()
            } else {
                vec![]
            };
            let mut d = hub.data.lock().await;
            if current(&d) {
                let list = d.models.entries.get_mut(&key).unwrap();
                list.loaded = Some(Instant::now());
                list.options = options;
            } else if d
                .models
                .entries
                .get(&key)
                .is_some_and(|list| list.revision == revision)
            {
                d.models.entries.remove(&key);
            } else {
                return;
            }
            d.models.generation += 1;
            hub.notify();
        });
        Ok(())
    }

    pub(in crate::runtime) async fn session_options(
        &self,
        id: &str,
        expected: &tuki_protocol::SetupTarget,
        handoff: Option<i64>,
        directories: Vec<String>,
    ) -> Result<tuki_protocol::SessionPreview> {
        let provider = &expected.provider;
        let target = |d: &Data| -> Result<_> {
            let t = d.threads.get(id).ok_or("Unknown thread")?;
            t.check_setup(expected)?;
            if t.handoff_position() != handoff || !self.available_provider(d, provider) {
                return Err("The agent changed. Review setup and try again.".into());
            }
            if !t.meta.fields["pendingSession"].is_null()
                || ((t.live.is_some() || t.meta.fields["sessionId"].is_string())
                    && !t.can_abandon())
            {
                return Err("Preview settings before starting a new session.".into());
            }
            d.check_directories(&t.meta.workspace, &directories)?;
            Ok((t.generation, d.provider_revision(provider)))
        };
        let initial = target(&*self.data.lock().await)?;
        let result = self
            .preview_options(provider, &expected.workspace, &directories)
            .await;
        if target(&*self.data.lock().await)? != initial {
            return Err("Session settings changed. Request a fresh preview.".into());
        }
        result?.ok_or_else(|| crate::agent::NO_PREVIEW.into())
    }

    pub(in crate::runtime) async fn delegation_model(
        &self,
        owner: &str,
        workspace: &str,
        provider: &str,
        requested: &str,
    ) -> Result<Value> {
        let (revision, known) = {
            let d = self.data.lock().await;
            let options = d
                .observed_session(workspace, provider, Some(owner))
                .map(|t| t.chat.options.as_slice())
                .filter(|opts| {
                    opts.iter()
                        .any(|o| o.id == "model" && !o.choices.is_empty())
                });
            (d.provider_revision(provider), options.map(<[_]>::to_vec))
        };
        let options = if let Some(known) = known {
            known
        } else {
            let _permit = self.model_reads.acquire().await?;
            // Only an explicitly unsupported preview or an empty model list can
            // defer validation to session/new. A failed preview is not evidence.
            let Some(preview) = self.preview_options(provider, workspace, &[]).await? else {
                return Ok(revision);
            };
            preview.options
        };
        if let Some(model) = options
            .iter()
            .find(|o| o.id == "model" && !o.choices.is_empty())
            && crate::runtime::conversations::next_model::available(
                &options,
                |id| id == "model",
                requested,
            )
            .is_none()
        {
            if options.iter().filter(|o| o.id == "model").count() > 1 {
                return Err(
                    "The agent reported conflicting model lists. Refresh its settings.".into(),
                );
            }
            let choices = model
                .choices
                .iter()
                .take(50)
                .map(|c| c.id.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(format!("Unknown model ID. Choose one of: {choices}").into());
        }
        Ok(revision)
    }

    async fn preview_options(
        &self,
        provider: &str,
        workspace: &str,
        directories: &[String],
    ) -> Result<Option<tuki_protocol::SessionPreview>> {
        let mut launch = crate::adapter_launch(&self.app, provider, workspace.into())
            .await
            .map_err(crate::unavailable)?
            .ok_or("Agent unavailable")?;
        let (reply, response) = tokio::sync::oneshot::channel();
        launch.purpose = Purpose::Options {
            directories: directories.iter().map(PathBuf::from).collect(),
            reply,
        };
        let session = Session::start(launch, None);
        let result = tokio::time::timeout(Duration::from_secs(30), response).await;
        session.close().await;
        // Provider errors may contain credentials or adapter output.
        let preview = result
            .map_err(|_| "Agent settings preview timed out.")?
            .map_err(|_| "Could not preview settings from this agent.")?;
        if matches!(preview, Err(crate::agent::NO_PREVIEW)) {
            return Ok(None);
        }
        let preview = preview?;
        let raw = serde_json::to_value(&preview)?;
        let mut filtered = raw.clone();
        agent_tools::secrets::redact(&mut filtered);
        if raw != filtered {
            return Err("Could not preview settings from this agent.".into());
        }
        Ok(Some(preview))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::Store;

    #[tokio::test]
    async fn archived_setups_keep_exact_project_references_until_cleared() {
        let store = Store::new(
            crate::storage::sqlite::Sqlite::open(std::path::Path::new(":memory:")).unwrap(),
        );
        let mut thread = Thread::new(
            json!({
                "id":"draft", "workspace":"primary", "provider":"agent", "archived":true,
                "setup":{"directories":["shared","shared-other"]}
            }),
            vec![],
            Value::Null,
        )
        .unwrap();
        assert_eq!(
            thread.setup_directories().collect::<Vec<_>>(),
            ["shared", "shared-other"]
        );
        thread.set_setup(&store, None).await.unwrap();
        assert!(thread.setup_directories().next().is_none());
    }
}

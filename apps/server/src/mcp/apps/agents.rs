//! Only the server chooses executable commands. A viewer can name one advertised
//! agent and model. A fresh ACP session must confirm the model again at launch.
use super::{AppState, DENIED, agent};
use std::{collections::BTreeMap, path::PathBuf};

struct Verified {
    provider: &'static str,
    version: &'static str,
    // Exact entry point relative to the installation's node_modules directory.
    script: &'static str,
    models: &'static [&'static str],
}

// Add a version only after dedicated-account checks of native tools and
// configured servers for both roles. Never infer isolation from sign-in.
const VERIFIED: &[Verified] = &[];

enum Source {
    #[cfg(test)]
    Fixture(String),
    Managed(&'static Verified, String),
    #[cfg(debug_assertions)]
    Scripted(Vec<String>),
}

pub(crate) struct Selection {
    source: Source,
    pub(super) model: String,
}

#[cfg(debug_assertions)]
fn scripted() -> Option<Vec<String>> {
    let cmd: Vec<String> =
        serde_json::from_str(&std::env::var("TUKI_TEST_APP_COMMAND").ok()?).ok()?;
    (!cmd.is_empty()).then_some(cmd)
}

impl Verified {
    fn command<'a>(
        &self,
        profile: &std::path::Path,
        adapter: &'a crate::Adapter,
    ) -> Option<&'a str> {
        let [node, script] = adapter.command.as_slice() else {
            return None;
        };
        let key = adapter.install_id.as_deref()?;
        if !adapter.enabled
            || self.version.is_empty()
            || adapter.version != self.version
            || !adapter.env.is_empty()
            || node != "tuki:node"
            || uuid::Uuid::parse_str(key).ok()?.to_string() != key
        {
            return None;
        }
        let path = std::path::Path::new(script);
        let relative = path.strip_prefix(profile.join("agents").join(key)).ok()?;
        let mut components = relative.components();
        if !path.is_absolute()
            || !matches!(components.next(), Some(std::path::Component::Normal(_)))
            || components.as_path() != std::path::Path::new("node_modules").join(self.script)
        {
            return None;
        }
        Some(script)
    }
}

fn catalog(
    state: &AppState,
    installed: &serde_json::Value,
) -> BTreeMap<&'static str, (Source, &'static [&'static str])> {
    #[cfg(debug_assertions)]
    if let Some(command) = scripted() {
        return [
            ("Test assistant", &["Standard", "Detailed"][..]),
            ("Test reviewer", &["Standard"][..]),
        ]
        .into_iter()
        .map(|(name, models)| {
            let mut args = command.clone();
            args.push(name.into());
            (name, (Source::Scripted(args), models))
        })
        .collect();
    }
    let mut agents = BTreeMap::new();
    if state.agents_file.is_some() || crate::paths::get().node.is_none() {
        return agents;
    }
    let Some(profile) = &crate::paths::get().data else {
        return agents;
    };
    for entry in VERIFIED {
        let managed = match entry.provider {
            "claude" => state.claude.is_none(),
            "codex" => state.codex.is_none(),
            _ => false,
        };
        if managed
            && !entry.models.is_empty()
            && let Ok(adapter) =
                serde_json::from_value::<crate::Adapter>(installed[entry.provider].clone())
            && let Some(script) = entry.command(profile, &adapter)
        {
            agents.insert(
                entry.provider,
                (Source::Managed(entry, script.into()), entry.models),
            );
        }
    }
    agents
}

pub(crate) fn agents(
    state: &AppState,
    installed: &serde_json::Value,
) -> BTreeMap<String, Vec<String>> {
    catalog(state, installed)
        .into_iter()
        .map(|(name, (_, models))| (name.into(), models.iter().map(|s| (*s).into()).collect()))
        .collect()
}

impl Selection {
    #[cfg(test)]
    pub(super) fn fixture(provider: &str) -> Self {
        Self {
            source: Source::Fixture(provider.into()),
            model: "selected".into(),
        }
    }

    pub(crate) fn resolve(
        state: &AppState,
        installed: &serde_json::Value,
        name: &str,
        model: &str,
    ) -> Result<Self, &'static str> {
        let (source, _) = catalog(state, installed)
            .remove(name)
            .filter(|(_, models)| models.contains(&model))
            .ok_or("No verified app agent is available for this model.")?;
        Ok(Self {
            source,
            model: model.into(),
        })
    }

    pub(super) async fn recheck(&self, state: &AppState) -> Result<(), &'static str> {
        match &self.source {
            #[cfg(debug_assertions)]
            Source::Scripted(_) => return Ok(()),
            #[cfg(test)]
            Source::Fixture(_) => return Ok(()),
            Source::Managed(entry, script) => {
                let profile = crate::paths::get().data.as_ref().ok_or(DENIED)?;
                let installed = crate::configured_adapters(state)
                    .await
                    .map_err(|_| DENIED)?;
                if installed
                    .get(entry.provider)
                    .and_then(|a| entry.command(profile, a))
                    != Some(script.as_str())
                {
                    return Err(DENIED);
                }
            }
        }
        Ok(())
    }

    pub(super) async fn launch(
        &self,
        state: &AppState,
        cwd: PathBuf,
    ) -> Result<agent::Launch, &'static str> {
        match &self.source {
            #[cfg(test)]
            Source::Fixture(provider) => crate::adapter_launch(state, provider, cwd)
                .await
                .map_err(|_| DENIED)?
                .ok_or(DENIED),
            Source::Managed(entry, script) => {
                let profile = crate::paths::get().data.as_ref().ok_or(DENIED)?;
                let root = tokio::fs::canonicalize(profile).await.map_err(|_| DENIED)?;
                let canonical = tokio::fs::canonicalize(script).await.map_err(|_| DENIED)?;
                let expected = std::path::Path::new(script);
                let relative = expected.strip_prefix(profile).map_err(|_| DENIED)?;
                if canonical != root.join(relative) {
                    return Err(DENIED);
                }
                self.recheck(state).await?;
                let launch = crate::adapter_launch(state, entry.provider, cwd)
                    .await
                    .map_err(|_| DENIED)?
                    .ok_or(DENIED)?;
                if launch.command.get(1) != Some(script) || launch.command.len() != 2 {
                    return Err(DENIED);
                }
                Ok(launch)
            }
            #[cfg(debug_assertions)]
            Source::Scripted(command) => Ok(crate::base_launch(state, cwd, command.clone())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_version_alone_never_qualifies_a_managed_command() {
        let folder = super::super::Folder::new().unwrap();
        let profile = &folder.0;
        let key = uuid::Uuid::new_v4().to_string();
        let entry = Verified {
            provider: "codex",
            version: "1.2.3",
            script: "example/start.js",
            models: &["small"],
        };
        let script = profile
            .join("agents")
            .join(&key)
            .join("example-test/node_modules/example/start.js");
        let installed = json!({"enabled":true,"version":"1.2.3","installId":key,"command":["tuki:node",script]});
        let matches = |value| {
            let adapter = serde_json::from_value(value).unwrap();
            entry.command(profile, &adapter).is_some()
        };
        assert!(matches(installed.clone()));
        for (field, changed) in [
            ("enabled", json!(false)),
            ("version", json!("1.2.4")),
            ("installId", json!(uuid::Uuid::new_v4().to_string())),
            ("env", json!({"EXAMPLE":"override"})),
            ("command", json!(["node", script])),
            ("command", json!(["tuki:node", script, "--extra"])),
            (
                "command",
                json!(["tuki:node", script.with_file_name("other.js")]),
            ),
            (
                "command",
                json!([
                    "tuki:node",
                    profile
                        .join("other/agents")
                        .join(&key)
                        .join("example-test/node_modules/example/start.js")
                ]),
            ),
        ] {
            let mut candidate = installed.clone();
            candidate[field] = changed;
            assert!(!matches(candidate), "{field}");
        }
    }
}

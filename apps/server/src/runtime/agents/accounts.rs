//! Several sign-ins for one installed agent. Every extra account is a provider
//! ID of its own, so threads, model lists, schedules and usage stay apart
//! without knowing about accounts. The agent owns everything inside the folder.
use crate::runtime::{
    Data, Hub, LoadAgentAccounts, RemoveAgentAccount, Result, SaveAgentAccount, Store, Value,
    contexts::discovery, json, preferences, uuid, workflows,
};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};
use tuki_protocol::{AgentAccountStatus, agent_of};

#[cfg(test)]
mod tests;

const FOLDERS: &str = "agent-accounts";
const DEFAULT: &str = "Default";
const CHANGED: &str = "This account changed. Review it and try again.";
pub(crate) const MISSING_FOLDER: &str = "This account's folder is missing. Restore the folder, or remove the account in Settings > Agent Providers.";

/// Only Claude Code and Codex have reviewed native context file layouts.
pub(in crate::runtime) fn native_contexts(provider: &str) -> bool {
    matches!(context_agent(agent_of(provider)), "claude" | "codex")
}

/// Registry IDs are exact. Legacy Kimi CLI uses a different profile layout.
fn preview_profile(agent: &str) -> Option<(&'static str, &'static str)> {
    Some(match agent {
        "registry-kiro" => ("KIRO_HOME", ".kiro"),
        "registry-kimi-code" => ("KIMI_CODE_HOME", ".kimi-code"),
        "registry-grok-build" => ("GROK_HOME", ".grok"),
        "registry-pi-acp" => ("PI_CODING_AGENT_DIR", ".pi/agent"),
        "registry-gemini" => ("GEMINI_CLI_HOME", ".gemini"),
        "registry-github-copilot-cli" => ("COPILOT_HOME", ".copilot"),
        "registry-qwen-code" => ("QWEN_HOME", ".qwen"),
        "registry-cline" => ("CLINE_DIR", ".cline"),
        "registry-opencode" | "registry-opencode-v2" => ("XDG_DATA_HOME", ".local/share/opencode"),
        "registry-kilo" => ("XDG_DATA_HOME", ".local/share/kilo"),
        _ => return None,
    })
}

pub(crate) fn compatible(agent: &str, version: &str) -> bool {
    // Only Kiro V3 stores sign-ins in KIRO_HOME.
    agent != "registry-kiro" || version.trim_start_matches('v').starts_with("3.")
}

pub(crate) fn folder_variable(agent: &str) -> Option<&'static str> {
    match context_agent(agent) {
        "claude" => Some("CLAUDE_CONFIG_DIR"),
        "codex" => Some("CODEX_HOME"),
        _ => preview_profile(agent).map(|(key, _)| key),
    }
}

// One account root may hold several process-specific directories. The same
// list protects the ACP process and its terminal login from stale overrides.
fn profile_paths(agent: &str) -> impl Iterator<Item = (&'static str, &'static str)> {
    let first =
        folder_variable(agent).map(|key| (key, if key == "XDG_DATA_HOME" { "data" } else { "" }));
    let extra: &'static [(&'static str, &'static str)] = match agent {
        "registry-cline" => &[("CLINE_DATA_DIR", "data")],
        "registry-opencode" | "registry-opencode-v2" => &[
            ("XDG_CONFIG_HOME", "config"),
            ("XDG_STATE_HOME", "state"),
            ("XDG_CACHE_HOME", "cache"),
            ("OPENCODE_CONFIG_DIR", "config/opencode"),
            ("OPENCODE_DB", "data/opencode/opencode.db"),
        ],
        "registry-kilo" => &[
            ("XDG_CONFIG_HOME", "config"),
            ("XDG_STATE_HOME", "state"),
            ("XDG_CACHE_HOME", "cache"),
            ("KILO_CONFIG_DIR", "config/kilo"),
        ],
        _ => &[],
    };
    first.into_iter().chain(extra.iter().copied())
}

pub(in crate::runtime) fn protected_setting(agent: &str, name: &str) -> bool {
    profile_paths(agent).any(|(key, _)| key.eq_ignore_ascii_case(name))
}

const ENCRYPTED: &str = "GEMINI_FORCE_ENCRYPTED_FILE_STORAGE";

pub(crate) fn shared_storage<'a>(
    agent: &str,
    mut env: impl Iterator<Item = (&'a String, &'a str)>,
) -> bool {
    agent == "registry-gemini"
        && (std::env::var(ENCRYPTED).is_ok_and(|v| v.eq_ignore_ascii_case("true"))
            || env
                .any(|(k, v)| k.eq_ignore_ascii_case(ENCRYPTED) && v.eq_ignore_ascii_case("true")))
}

/// Older registry installations share the same default settings as local installs.
pub(in crate::runtime) fn context_agent(agent: &str) -> &str {
    match agent {
        "registry-claude-acp" => "claude",
        "registry-codex-acp" => "codex",
        other => other,
    }
}

/// Whether an agent keeps `CLAUDE.md`-style settings rather than Codex ones.
pub(in crate::runtime) fn is_claude(provider: &str) -> bool {
    context_agent(agent_of(provider)) == "claude"
}

/// An extra account's provider ID and the settings folder it uses.
pub(in crate::runtime) type ConfigFolder = (String, PathBuf);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::runtime) struct AgentAccount {
    pub id: String,
    pub name: String,
    /// The agent's first account has no folder. It keeps the environment that
    /// Tuki started with.
    pub folder: Option<PathBuf>,
    /// Tuki created this folder.
    pub managed: bool,
    pub revision: String,
}

fn overlaps(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

fn primary_folders<'a>(
    agent: &str,
    env: impl Iterator<Item = (&'a String, &'a str)>,
) -> Vec<PathBuf> {
    let Some((key, default)) = preview_profile(agent) else {
        return vec![];
    };
    let [.., home] = discovery::homes();
    let mut folders = vec![home.join(default)];
    let app = if agent == "registry-kilo" {
        "kilo"
    } else {
        "opencode"
    };
    if key == "XDG_DATA_HOME" {
        for base in [".config", ".cache", ".local/state"] {
            folders.push(home.join(base).join(app));
        }
    }
    // The override can be a home shared with unrelated programs (including
    // Tuki itself). Reserve just the subdirectory the agent actually uses.
    let location = |name: &str, base: PathBuf| {
        if name.eq_ignore_ascii_case("GEMINI_CLI_HOME") {
            base.join(".gemini")
        } else if name
            .get(..4)
            .is_some_and(|p| p.eq_ignore_ascii_case("XDG_"))
        {
            base.join(app)
        } else {
            base
        }
    };
    for (name, _) in profile_paths(agent) {
        if let Some(path) = std::env::var_os(name).filter(|p| !p.is_empty()) {
            folders.push(location(name, path.into()));
        }
    }
    for (name, path) in env {
        if protected_setting(agent, name) && !path.is_empty() {
            folders.push(location(name, path.into()));
        }
    }
    folders
}

/// The folder setting for an extra account. The first account gets none.
pub(crate) async fn apply_profile(
    store: Option<&Store>,
    provider: &str,
    env: &mut HashMap<String, String>,
) -> std::result::Result<(), StatusCode> {
    let agent = agent_of(provider);
    if agent == provider && (preview_profile(agent).is_none() || store.is_none()) {
        return Ok(());
    }
    if agent != provider
        && (folder_variable(agent).is_none()
            || shared_storage(agent, env.iter().map(|(k, v)| (k, v.as_str()))))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let saved = store
        .ok_or(StatusCode::BAD_REQUEST)?
        .run(LoadAgentAccounts)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let accounts = serde_json::from_value::<Vec<AgentAccount>>(saved)
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let mut others = primary_folders(agent, env.iter().map(|(k, v)| (k, v.as_str())));
    if agent == provider {
        if accounts.iter().any(|a| a.folder.is_some()) {
            tokio::task::spawn_blocking(move || {
                for account in accounts.into_iter().filter_map(|a| a.folder) {
                    let path = dunce::canonicalize(&account).unwrap_or(account);
                    if others.iter().any(|p| {
                        overlaps(&path, &dunce::canonicalize(p).unwrap_or_else(|_| p.clone()))
                    }) {
                        return Err(StatusCode::CONFLICT);
                    }
                }
                Ok(())
            })
            .await
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
        }
        return Ok(());
    }
    let folder = accounts
        .iter()
        .find(|account| account.id == provider)
        .and_then(|account| account.folder.as_ref()?.to_str().map(str::to_owned))
        .ok_or(StatusCode::BAD_REQUEST)?;
    let mut nested: Vec<_> = profile_paths(agent)
        .filter_map(|(_, suffix)| (!suffix.is_empty()).then_some(suffix))
        .collect();
    match agent {
        "registry-gemini" => nested.push(".gemini"),
        "registry-kilo" => nested.push("data/kilo"),
        _ => {}
    }
    // Launch with the path the user chose. An agent can name its keychain entry
    // after the literal text.
    others.extend(
        accounts
            .into_iter()
            .filter(|a| a.id != provider)
            .filter_map(|a| a.folder),
    );
    // An update can change the default folder, and a link can change its target.
    let folder = tokio::task::spawn_blocking(move || {
        if !Path::new(&folder).is_dir() {
            return Err(StatusCode::GONE);
        }
        let resolved = dunce::canonicalize(&folder).map_err(|_| StatusCode::GONE)?;
        // A linked data or config directory can silently redirect a child profile.
        for suffix in nested {
            let mut child = resolved.clone();
            for part in Path::new(suffix).components() {
                child.push(part);
                if child.symlink_metadata().is_ok()
                    && dunce::canonicalize(&child).as_ref().ok() != Some(&child)
                {
                    return Err(StatusCode::CONFLICT);
                }
            }
        }
        for path in others {
            let other = dunce::canonicalize(&path).unwrap_or(path);
            if overlaps(&resolved, &other) {
                return Err(StatusCode::CONFLICT);
            }
        }
        Ok(folder)
    })
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
    env.retain(|key, _| !protected_setting(agent, key));
    for (variable, suffix) in profile_paths(agent) {
        let value = if suffix.is_empty() {
            folder.clone()
        } else {
            Path::new(&folder)
                .join(Path::new(suffix).components().collect::<PathBuf>())
                .to_string_lossy()
                .into_owned()
        };
        env.insert(variable.into(), value);
    }
    Ok(())
}

fn checked_name(name: &str) -> Result<String> {
    let name = name.trim();
    if !(1..=40).contains(&name.chars().count()) || name.chars().any(char::is_control) {
        return Err("Enter an account name of up to 40 characters.".into());
    }
    Ok(name.to_owned())
}

fn profile() -> Result<PathBuf> {
    let data = crate::paths::get()
        .data
        .as_deref()
        .ok_or("Missing profile directory.")?;
    Ok(dunce::canonicalize(data)?)
}

/// `taken` holds resolved folders with the account that uses each one.
fn existing(folder: &str, profile: &Path, taken: &[(PathBuf, String)]) -> Result<PathBuf> {
    let path = PathBuf::from(folder);
    if !discovery::local(&path) || folder.chars().any(char::is_control) || !path.is_dir() {
        return Err("Choose an existing folder on this computer.".into());
    }
    let resolved = dunce::canonicalize(&path)?;
    let [.., home] = discovery::homes();
    // A kept folder from a removed account is the only choice inside the profile.
    let kept = resolved.parent() == Some(&profile.join(FOLDERS));
    if resolved.parent().is_none()
        || dunce::canonicalize(home).is_ok_and(|home| home.starts_with(&resolved))
        || profile.starts_with(&resolved)
        || (resolved.starts_with(profile) && !kept)
    {
        return Err("Choose a folder that only holds this agent's settings.".into());
    }
    if let Some((_, name)) = taken.iter().find(|(used, _)| overlaps(&resolved, used)) {
        return Err(format!("{name} already uses this folder.").into());
    }
    Ok(path)
}

fn create(profile: &Path, key: &str) -> Result<PathBuf> {
    let root = profile.join(FOLDERS);
    let builder = fs::DirBuilder::new();
    #[cfg(unix)]
    let builder = {
        use std::os::unix::fs::DirBuilderExt as _;
        let mut builder = builder;
        builder.mode(0o700);
        builder
    };
    if let Err(error) = builder.create(&root)
        && error.kind() != std::io::ErrorKind::AlreadyExists
    {
        return Err(error.into());
    }
    if dunce::canonicalize(&root)? != root {
        return Err("The profile's account folder is a link. Replace it with a folder.".into());
    }
    let folder = root.join(key);
    builder.create(&folder)?;
    Ok(folder)
}

/// Only a direct child that Tuki created may be deleted, never what a link in
/// its place points to.
fn delete(profile: &Path, folder: &Path) -> Result<()> {
    if folder.parent() != Some(&profile.join(FOLDERS))
        || !fs::symlink_metadata(folder)?.is_dir()
        || dunce::canonicalize(folder)? != folder
    {
        return Err("Unexpected account folder.".into());
    }
    fs::remove_dir_all(folder)?;
    Ok(())
}

/// ACP reports these labels for display only, so nothing is keyed by them.
/// They support a hint that two accounts might share a sign-in. A plan name
/// without further detail is too common to say anything.
fn sign_in(state: Option<&str>) -> Option<&str> {
    state?
        .strip_prefix("authenticated / ")
        .filter(|label| label.contains(" - "))
}

impl Data {
    /// Agents that are installed or configured by the host.
    fn agent_ids(&self) -> impl Iterator<Item = &str> {
        self.configured.iter().copied().chain(
            self.agents
                .as_object()
                .into_iter()
                .flat_map(|agents| agents.keys().map(String::as_str))
                .filter(|id| !self.configured.contains(id)),
        )
    }

    /// Extra accounts by name. Their IDs are random.
    fn accounts_of(&self, agent: &str) -> impl Iterator<Item = &AgentAccount> {
        let mut accounts: Vec<_> = self
            .agent_accounts
            .values()
            .filter(|account| account.folder.is_some() && agent_of(&account.id) == agent)
            .collect();
        accounts.sort_by_cached_key(|account| account.name.to_lowercase());
        accounts.into_iter()
    }

    /// Each agent followed by its extra accounts.
    pub(in crate::runtime) fn provider_ids(&self) -> impl Iterator<Item = &str> {
        self.agent_ids().flat_map(|agent| {
            std::iter::once(agent).chain(self.accounts_of(agent).map(|a| a.id.as_str()))
        })
    }

    /// Settings folders of the extra accounts whose agent is installed.
    pub(in crate::runtime) fn config_folders(&self) -> Vec<ConfigFolder> {
        self.provider_ids()
            .filter_map(|id| Some((id.to_owned(), self.agent_accounts.get(id)?.folder.clone()?)))
            .collect()
    }

    pub(in crate::runtime) fn supports_accounts(&self, agent: &str) -> bool {
        folder_variable(agent).is_some()
            && !shared_storage(
                agent,
                self.agents[agent]["env"]
                    .as_object()
                    .into_iter()
                    .flatten()
                    .filter_map(|(k, v)| Some((k, v.as_str()?))),
            )
            && compatible(
                agent,
                self.agents[agent]["version"].as_str().unwrap_or_default(),
            )
    }

    fn preview_folders(&self) -> Vec<(PathBuf, String)> {
        let mut taken = Vec::new();
        for id in self.agent_ids().filter(|id| preview_profile(id).is_some()) {
            let env = self.agents[id]["env"]
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(|(k, v)| Some((k, v.as_str()?)));
            for path in primary_folders(id, env) {
                taken.push((path, self.provider_name(id)));
            }
        }
        taken
    }

    fn agent_name<'a>(&'a self, agent: &'a str) -> &'a str {
        if context_agent(agent) == "claude" {
            return "Claude Code";
        }
        self.agents[agent]["name"]
            .as_str()
            .filter(|_| !self.configured.contains(&agent))
            .unwrap_or(match agent {
                "codex" => "Codex",
                other => other,
            })
    }

    fn account_name(&self, provider: &str) -> &str {
        self.agent_accounts
            .get(provider)
            .map_or(DEFAULT, |account| &account.name)
    }

    /// Name the account only once there is a choice between several.
    pub(in crate::runtime) fn provider_name(&self, provider: &str) -> String {
        let agent = agent_of(provider);
        let name = self.agent_name(agent);
        if agent == provider && self.accounts_of(agent).next().is_none() {
            return name.to_owned();
        }
        format!("{name} · {}", self.account_name(provider))
    }

    pub(in crate::runtime) fn installed(&self) -> Value {
        self.provider_ids()
            // The client knows the host's own agents. Send one only to name its account.
            .filter(|id| {
                !self.configured.contains(id)
                    || self.agent_accounts.contains_key(*id)
                    || self.accounts_of(id).next().is_some()
            })
            .map(|id| {
                let agent = agent_of(id);
                let host = json!({"version":"Configured", "enabled":true});
                let saved = if self.configured.contains(&agent) {
                    &host
                } else {
                    &self.agents[agent]
                };
                let mut row = json!({
                    "id": id,
                    "name": self.provider_name(id),
                    "version": saved["version"],
                    "enabled": saved["enabled"],
                    "inUse": self.agent_in_use(id),
                    "revision": self.provider_revision(id),
                    "installId": if id == agent { &saved["installId"] } else { &Value::Null },
                });
                let supported = self.supports_accounts(agent);
                if supported || self.accounts_of(agent).next().is_some() {
                    row["account"] = json!({
                        "agent": agent,
                        "agentName": self.agent_name(agent),
                        "name": self.account_name(id),
                        "revision": self.agent_accounts.get(id).map(|a| &a.revision),
                    });
                    if !supported {
                        row["account"]["unavailable"] = json!(true);
                        if agent != id {
                            row["enabled"] = json!(false);
                        }
                    }
                    if preview_profile(agent).is_some() {
                        row["account"]["preview"] = json!(true);
                        if folder_variable(agent) == Some("XDG_DATA_HOME") {
                            row["account"]["layout"] = json!("xdg");
                        } else if agent == "registry-gemini" {
                            row["account"]["layout"] = json!("gemini");
                        }
                    }
                }
                row
            })
            .collect()
    }

    /// Changes whenever a preview or sign-in from before must no longer apply.
    pub(in crate::runtime) fn provider_revision(&self, provider: &str) -> Value {
        let agent = agent_of(provider);
        if agent != provider && !self.agent_accounts.contains_key(provider) {
            json!("removed")
        } else if self.configured.contains(&agent) {
            Value::Null
        } else {
            self.agents[agent]["revision"].clone()
        }
    }

    /// Drop default choices that would point at a provider that no longer exists.
    pub(in crate::runtime) fn preferences_without(&self, gone: impl Fn(&str) -> bool) -> Value {
        let mut prefs = self.preferences.clone();
        preferences::drop_account_models(&mut prefs, &gone);
        if prefs["provider"].as_str().is_some_and(&gone) {
            prefs["provider"] = preferences::defaults()["provider"].clone();
        }
        if let Some(changes) = prefs["agentChanges"].as_array_mut() {
            changes.retain(|c| {
                c["field"] != "provider"
                    || !["before", "after"]
                        .iter()
                        .any(|key| c[*key].as_str().is_some_and(&gone))
            });
        }
        if let Some(map) = prefs["overrides"].as_object_mut() {
            map.retain(|_, provider| !provider.as_str().is_some_and(&gone));
        }
        preferences::disable_missing_suggestions(&mut prefs, gone);
        prefs
    }

    fn check_account_name(&self, agent: &str, id: &str, name: &str) -> Result<()> {
        let wanted = name.to_lowercase();
        if std::iter::once(agent)
            .chain(self.accounts_of(agent).map(|a| a.id.as_str()))
            .any(|other| other != id && self.account_name(other).to_lowercase() == wanted)
        {
            return Err("Another account already has this name.".into());
        }
        Ok(())
    }

    /// Agents report sign-in per project folder, but it belongs to the account.
    fn last_status(&self, provider: &str) -> Option<&Value> {
        self.accounts
            .iter()
            .filter(|((id, _), _)| id == provider)
            .map(|(_, status)| status)
            .max_by_key(|status| status["checked"].as_u64())
    }

    pub(in crate::runtime) fn account_status(&self) -> Vec<AgentAccountStatus> {
        let state = |id: &str| self.last_status(id).and_then(|s| s["state"].as_str());
        self.provider_ids()
            .map(|id| {
                let account = self.agent_accounts.get(id);
                let label = sign_in(state(id));
                AgentAccountStatus {
                    id: id.to_owned(),
                    folder: account
                        .and_then(|a| a.folder.as_ref())
                        .map(|path| path.display().to_string()),
                    managed: account.is_some_and(|a| a.managed),
                    state: state(id).map(str::to_owned),
                    quota: self
                        .last_status(id)
                        .and_then(|s| serde_json::from_value(s["quota"].clone()).ok())
                        .unwrap_or_default(),
                    same_as: self
                        .provider_ids()
                        .find(|other| {
                            *other != id
                                && agent_of(other) == agent_of(id)
                                && label.is_some()
                                && sign_in(state(other)) == label
                        })
                        .map(|other| self.account_name(other).to_owned()),
                }
            })
            .collect()
    }
}

impl Hub {
    pub(in crate::runtime) async fn add_agent_account(
        &self,
        agent: String,
        name: String,
        folder: Option<String>,
        preview: bool,
    ) -> Result<String> {
        let name = checked_name(&name)?;
        // Every account change holds this lock, so two viewers cannot claim one folder.
        let _guard = self.context_writes.lock().await;
        let (mut taken, id) = {
            let d = self.data.lock().await;
            if !d.supports_accounts(&agent) || !d.agent_ids().any(|id| id == agent) {
                return Err("This agent can't keep separate accounts.".into());
            }
            if preview_profile(&agent).is_some() && !preview {
                return Err(
                    "Confirm the multiple-account preview before adding an account.".into(),
                );
            }
            d.check_account_name(&agent, "", &name)?;
            let mut taken: Vec<_> = d
                .agent_accounts
                .values()
                .filter_map(|a| Some((a.folder.clone()?, d.provider_name(&a.id))))
                .collect();
            if folder.is_some() {
                taken.extend(d.preview_folders());
            }
            let id = std::iter::repeat_with(|| format!("{agent}~{}", &uuid()[..8]))
                .find(|id| !d.agent_accounts.contains_key(id))
                .expect("an unused key");
            (taken, id)
        };
        let key = id[agent.len() + 1..].to_owned();
        let managed = folder.is_none();
        let folder = tokio::task::spawn_blocking(move || -> Result<PathBuf> {
            let profile = profile()?;
            let Some(folder) = folder else {
                return create(&profile, &key);
            };
            let [claude, codex, _] = discovery::homes();
            taken.extend([(claude, "Claude Code".into()), (codex, "Codex".into())]);
            for (path, _) in &mut taken {
                if let Ok(resolved) = dunce::canonicalize(&path) {
                    *path = resolved;
                }
            }
            existing(&folder, &profile, &taken)
        })
        .await??;
        let account = AgentAccount {
            id: id.clone(),
            name,
            folder: Some(folder),
            managed,
            revision: uuid(),
        };
        self.save_agent_account(&mut *self.data.lock().await, account)
            .await?;
        Ok(id)
    }

    async fn save_agent_account(&self, d: &mut Data, account: AgentAccount) -> Result<()> {
        self.store
            .run(SaveAgentAccount {
                id: account.id.clone(),
                account: serde_json::to_value(&account)?,
            })
            .await?;
        d.agent_accounts.insert(account.id.clone(), account);
        self.notify();
        Ok(())
    }

    pub(in crate::runtime) async fn rename_agent_account(
        &self,
        id: String,
        revision: Option<String>,
        name: String,
    ) -> Result<()> {
        let name = checked_name(&name)?;
        let _guard = self.context_writes.lock().await;
        let mut d = self.data.lock().await;
        let agent = agent_of(&id);
        let current = d.agent_accounts.get(&id);
        // The first account has no record until it gets a name.
        if current.map(|a| &a.revision) != revision.as_ref()
            || folder_variable(agent).is_none()
            || !d.provider_ids().any(|known| known == id)
        {
            return Err(CHANGED.into());
        }
        d.check_account_name(agent, &id, &name)?;
        let account = AgentAccount {
            name,
            revision: uuid(),
            folder: current.and_then(|a| a.folder.clone()),
            managed: current.is_some_and(|a| a.managed),
            id,
        };
        self.save_agent_account(&mut d, account).await?;
        Ok(())
    }

    pub(in crate::runtime) async fn remove_agent_account(
        &self,
        id: String,
        revision: String,
        delete_folder: bool,
    ) -> Result<()> {
        let _guard = self.context_writes.lock().await;
        let mut d = self.data.lock().await;
        let account = d
            .agent_accounts
            .get(&id)
            .filter(|a| a.revision == revision && a.folder.is_some())
            .cloned()
            .ok_or(CHANGED)?;
        if delete_folder && !account.managed {
            return Err("Tuki didn't create this folder, so it can't delete it.".into());
        }
        if d.agent_in_use(&id) {
            return Err("Disconnect this account's live conversations first.".into());
        }
        if d.saved_workflows().any(|w| workflows::uses_agent(w, &id)) {
            return Err("Remove workflows that use this account first.".into());
        }
        if d.saved_schedules().any(|s| s.spec.provider == id) {
            return Err("Choose another account for this account's scheduled tasks first.".into());
        }
        let protected = if delete_folder {
            let mut paths = d.preview_folders();
            paths.extend(
                d.agent_accounts
                    .values()
                    .filter(|a| a.id != id)
                    .filter_map(|a| Some((a.folder.clone()?, a.name.clone()))),
            );
            paths
        } else {
            vec![]
        };
        let preferences = d.preferences_without(|provider| provider == id);
        self.store
            .run(RemoveAgentAccount {
                id: id.clone(),
                preferences: preferences.clone(),
            })
            .await?;
        d.apply_preferences(preferences);
        d.models.forget_provider(&id);
        d.accounts.retain(|(provider, _), _| provider != &id);
        d.agent_accounts.remove(&id);
        drop(d);
        self.notify();
        if delete_folder && let Some(folder) = account.folder {
            let shown = folder.display().to_string();
            tokio::task::spawn_blocking(move || {
                for (path, _) in protected {
                    if overlaps(&folder, &dunce::canonicalize(&path).unwrap_or(path)) {
                        return Err("Another account uses this folder.".into());
                    }
                }
                delete(&profile()?, &folder)
            })
                .await?
                .map_err(|_| {
                    format!(
                        "The account was removed, but its folder could not be deleted. Check whether another account uses {shown}."
                    )
                })?;
        }
        Ok(())
    }
}

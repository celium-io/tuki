//! Only the destination resolves a project folder, credentials and Git remote.
use super::registry::Grant;
use crate::runtime::{
    Arc, Hub, Result, Value, delegation, json, workspace::git, worktrees::NewWorktree,
};
use sha2::{Digest, Sha256};
use std::path::Path;
use tuki_protocol::{ExecutionReply, HostCapacity, HostOperation, RemoteChoices, RemoteRun};

pub(in crate::runtime) fn enabled() -> bool {
    ["TUKI_LINKED_HOSTS", "TUKI_REMOTE_EXECUTION"]
        .iter()
        .all(|key| std::env::var_os(key).is_some_and(|v| v == "1"))
}

pub(super) async fn repository_id(root: &str) -> Result<String> {
    let remote = git(Path::new(root), &["remote", "get-url", "origin"])
        .await
        .map_err(|_| "Configure a Git origin on both computers.")?;
    let mut remote = remote.trim().to_owned();
    if !Path::new(&remote).is_absolute() {
        if let Ok(mut url) = reqwest::Url::parse(&remote) {
            if !matches!(url.scheme(), "https" | "ssh") || url.host().is_none() {
                return Err("Unsupported Git origin.".into());
            }
            url.set_query(None);
            url.set_fragment(None);
            let _ = url.set_password(None);
            let _ = url.set_username("");
            remote = url.to_string();
        } else if !remote.starts_with("git@") {
            return Err("Use a shared Git origin.".into());
        }
    }
    use base64::{Engine, engine::general_purpose::STANDARD};
    Ok(STANDARD.encode(Sha256::digest(remote.as_bytes())))
}

pub(super) fn validate(run: &RemoteRun) -> Result<()> {
    delegation::validate_task(&run.title, &run.message, run.model.as_deref())?;
    if run.branch.len() > 240
        || run.provider.len() > 256
        || run.tools.as_ref().is_some_and(|v| v.len() > TOOLS.len())
    {
        return Err("Check the branch, agent and required tools.".into());
    }
    Ok(())
}

const MAX_AGENTS: usize = 24;
const MAX_MODELS: usize = 48;
const TOOLS: [&str; 12] = [
    "git",
    "node",
    "pnpm",
    "cargo",
    "rustc",
    "xcodebuild",
    "python",
    "python3",
    "docker",
    "go",
    "java",
    "swift",
];

fn tool_available(tool: &str) -> bool {
    let path = std::env::var_os("PATH").unwrap_or_default();
    TOOLS.contains(&tool)
        && std::env::split_paths(&path)
            .filter(|dir| dir.is_absolute())
            .any(|dir| {
                let extensions: &[&str] = if cfg!(windows) {
                    &[".exe", ".cmd", ".bat"]
                } else {
                    &[""]
                };
                extensions.iter().any(|ext| {
                    let path = dir.join(format!("{tool}{ext}"));
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        path.metadata().is_ok_and(|meta| {
                            meta.is_file() && meta.permissions().mode() & 0o111 != 0
                        })
                    }
                    #[cfg(not(unix))]
                    path.is_file()
                })
            })
}

fn model_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._:".contains(&b))
}

pub(super) fn include_choices(result: &mut RemoteChoices, choices: RemoteChoices) {
    for (id, models) in choices.agents {
        if !tuki_protocol::valid_agent_id(&id)
            || result.agents.len() >= MAX_AGENTS && !result.agents.contains_key(&id)
        {
            continue;
        }
        let list = result.agents.entry(id).or_default();
        for model in models {
            if list.len() < MAX_MODELS && model_id(&model) && !list.contains(&model) {
                list.push(model);
            }
        }
    }
    for tool in choices.tools {
        if TOOLS.contains(&tool.as_str()) && !result.tools.contains(&tool) {
            result.tools.push(tool);
        }
    }
}

pub(super) fn eligible(run: &RemoteRun, info: &HostCapacity) -> bool {
    run.os.as_ref().is_none_or(|os| os == &info.os)
        && info.available_mb >= run.min_memory_mb.unwrap_or_default()
}

fn receipt(value: Value, branch: Option<String>) -> Result<ExecutionReply> {
    let field = |name: &str| {
        value[name]
            .as_str()
            .map(str::to_owned)
            .ok_or("Invalid receipt.")
    };
    Ok(ExecutionReply::Task {
        task_id: field("taskId")?,
        thread_id: field("threadId")?,
        status: field("status")?,
        result: field("result").ok(),
        truncated: value["truncated"] == true,
        branch,
    })
}

impl Hub {
    async fn matching_checkout(
        &self,
        repository: &str,
        branch: Option<&str>,
        project: Option<&str>,
    ) -> Result<(String, String)> {
        let folders = self.data.lock().await.folders.clone();
        let mut chosen = None;
        for folder in folders.into_iter().filter(|f| f.primary) {
            let Some(id) = folder.id else { continue };
            if project.is_some_and(|p| p != id)
                || repository_id(&folder.root).await.as_deref().ok() != Some(repository)
            {
                continue;
            }
            if let Some(branch) = branch
                && crate::runtime::worktrees::can_host(Path::new(&folder.root), branch)
                    .await
                    .is_err()
            {
                continue;
            }
            if chosen.replace((id, folder.root)).is_some() {
                return Err("More than one matching checkout.".into());
            }
        }
        chosen.ok_or_else(|| "No matching checkout.".into())
    }

    async fn worker_choices(&self, repository: &str) -> Result<RemoteChoices> {
        let (project, root) = self.matching_checkout(repository, None, None).await?;
        let tools = tokio::task::spawn_blocking(|| {
            TOOLS
                .into_iter()
                .filter(|id| tool_available(id))
                .map(String::from)
                .collect()
        })
        .await?;
        let d = self.data.lock().await;
        d.check(&root)?;
        if d.worktree_project(&root)? != project {
            return Err("Checkout changed.".into());
        }
        let agents = d
            .provider_ids()
            .filter(|id| tuki_protocol::valid_agent_id(id) && self.available_provider(&d, id))
            .take(MAX_AGENTS)
            .map(|id| {
                let models = d
                    .observed_session(&root, id, None)
                    .map(|t| t.chat.options.as_slice())
                    .or_else(|| d.cached_options(&root, id))
                    .and_then(|opts| opts.iter().find(|o| o.id == "model"))
                    .into_iter()
                    .flat_map(|o| &o.choices)
                    .filter(|choice| model_id(&choice.id))
                    .take(MAX_MODELS)
                    .map(|choice| choice.id.clone())
                    .collect();
                (id.to_owned(), models)
            })
            .collect();
        Ok(RemoteChoices { agents, tools })
    }

    async fn capacity(
        &self,
        repository: &str,
        provider: &str,
        branch: &str,
        tools: Vec<String>,
        project: Option<&str>,
    ) -> Result<(HostCapacity, String)> {
        if tools.len() > TOOLS.len()
            || !tokio::task::spawn_blocking(move || tools.iter().all(|tool| tool_available(tool)))
                .await?
        {
            return Err("Missing tools.".into());
        }
        let busy = {
            let d = self.data.lock().await;
            if !self.available_provider(&d, provider) {
                return Err("Agent unavailable.".into());
            }
            d.threads
                .values()
                .filter(|t| t.busy_including_scheduled_work())
                .count() as u32
        };
        let (id, root) = self
            .matching_checkout(repository, Some(branch), project)
            .await?;
        let report = super::super::resources::capacity().await?;
        Ok((
            HostCapacity {
                project: id,
                os: std::env::consts::OS.into(),
                available_mb: (report.total_memory.saturating_sub(report.host.memory) >> 20) as u32,
                cpu: report.host.cpu.unwrap_or(100.).round() as u32,
                busy,
            },
            root,
        ))
    }

    pub(super) async fn handle_execution(
        self: &Arc<Self>,
        grant: &Grant,
        operation: HostOperation,
    ) -> Result<ExecutionReply> {
        let live = || {
            if grant.control && !*grant.revoked.borrow() {
                Ok(())
            } else {
                Err("Access ended.")
            }
        };
        live()?;
        let key = |owner: &str| format!("linked:{}:{owner}", grant.id);
        match operation {
            HostOperation::Choices { repository } => {
                let choices = self.worker_choices(&repository).await?;
                live()?;
                Ok(ExecutionReply::Choices { choices })
            }
            HostOperation::Probe {
                repository,
                provider,
                tools,
                branch,
            } => {
                let (capacity, _) = self
                    .capacity(&repository, &provider, &branch, tools, None)
                    .await?;
                live()?;
                Ok(ExecutionReply::Capacity { capacity })
            }
            HostOperation::Result { owner, task_id } => {
                let d = self.data.lock().await;
                live()?;
                let t = d
                    .threads
                    .get(delegation::task_thread(&task_id)?)
                    .ok_or("Unknown task.")?;
                receipt(t.task_status(&key(&owner), &task_id)?, None)
            }
            HostOperation::Start {
                repository,
                project,
                commit,
                owner,
                run,
            } => {
                let run = *run;
                validate(&run)?;
                uuid::Uuid::parse_str(&owner)?;
                let owner = key(&owner);
                let (capacity, root) = self
                    .capacity(
                        &repository,
                        &run.provider,
                        &run.branch,
                        run.tools.clone().unwrap_or_default(),
                        Some(&project),
                    )
                    .await?;
                if !eligible(&run, &capacity) {
                    return Err("Requirements changed.".into());
                }
                live()?;
                let checkout = NewWorktree::pinned(&root, project, &run.branch, &commit).await?;
                live()?;
                checkout.add().await?;
                let staged = async {
                    let head = git(Path::new(&checkout.path), &["rev-parse", "HEAD"]).await?;
                    if head.trim() != commit || repository_id(&root).await? != repository {
                        return Err("Checkout changed.".into());
                    }
                    let mut d = self.data.lock().await;
                    live()?;
                    d.check_removal(&checkout.path)?;
                    if d.worktree_project(&root)? != checkout.project_id
                        || d.folder(&checkout.path).is_some()
                        || !self.available_provider(&d, &run.provider)
                        || d.threads.values().filter(|t| t.running_for(&owner)).count() >= 8
                    {
                        return Err("Project, agent or capacity changed.".into());
                    }
                    let meta = json!({
                        "title": run.title, "customTitle": true,
                        "unread": true, "isolatedTask": true
                    });
                    let mut child = d.new_thread(root.clone(), Some(run.provider), meta)?;
                    child.meta.workspace.clone_from(&checkout.path);
                    let task = delegation::Task {
                        message: run.message,
                        model: run.model,
                        contract: None,
                        group_id: None,
                    };
                    let id = child
                        .stage_checkout_task(
                            &self.store,
                            &owner,
                            task,
                            vec![],
                            None,
                            Some(&checkout.project_id),
                        )
                        .await?;
                    d.managed_worktrees.insert(checkout.path.clone());
                    d.register_worktree(
                        &checkout.path,
                        &checkout.project_id,
                        Some(&checkout.branch),
                    );
                    d.projects.push(checkout.path.clone());
                    let thread = child.id();
                    d.threads.insert(thread.clone(), child);
                    Ok(delegation::start(self, d.thread(&thread)?, &owner, &id).await)
                }
                .await;
                receipt(checkout.finish(staged).await?, Some(checkout.branch))
            }
        }
    }
}

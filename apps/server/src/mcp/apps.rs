//! A server-owned app request. No viewer command or ordinary chat issues these grants.
use super::{Scope, Tools, json_block};
use crate::{
    AppState, agent,
    storage::{Operation, Store},
};
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use std::time::Duration;

mod query;
mod writes;
use crate::storage::app_writes::{Proposal, Settings};
pub use writes::{Answer, Outcome, Review};
#[cfg(test)]
mod tests;

const DENIED: &str = "App access unavailable.";

/// An assistant follows the whole published app. A builder must be explicitly
/// started against the current editor revision, including any unpublished draft.
#[derive(Clone, Copy)]
pub enum Role {
    Assistant { published: i64 },
    Builder { revision: i64 },
}

impl Role {
    fn tool(self) -> (&'static str, &'static str) {
        match self {
            Self::Assistant { .. } => ("app_describe", "Describe all views in the published app."),
            Self::Builder { .. } => (
                "app_read_draft",
                "Read the editable definition without records.",
            ),
        }
    }
}

pub(super) struct Grant {
    store: Store,
    id: String,
    role: Role,
    active: AtomicBool,
    refused: Arc<AtomicBool>,
    reads: AtomicUsize,
    pages: tokio::sync::Mutex<query::Pages>,
    settings: std::sync::OnceLock<Settings>,
    pending: std::sync::Mutex<Option<Vec<Proposal>>>,
}

impl Grant {
    fn allowed(&self) -> bool {
        self.active.load(Ordering::Acquire) && !self.refused.load(Ordering::Acquire)
    }

    pub(super) fn definitions(&self) -> Vec<Value> {
        let (name, description) = self.role.tool();
        let mut tools = vec![json!({"name":name,"description":description,"inputSchema":{
            "type":"object","properties":{},"additionalProperties":false
        }})];
        if matches!(self.role, Role::Assistant { .. }) {
            tools.extend(query::tools());
            if self.writable() {
                tools.push(writes::tool());
            }
        }
        tools
    }

    async fn read(&self) -> Result<Value, &'static str> {
        match self.role {
            Role::Assistant { published } => {
                let mut app = self
                    .store
                    .run(Operation::DescribeApp {
                        id: self.id.clone(),
                        published,
                    })
                    .await
                    .map_err(|_| DENIED)?;
                if self.writable() {
                    app["writePolicy"] = json!(self.settings.get().ok_or(DENIED)?.policy);
                } else if let Some(views) = app["views"].as_array_mut() {
                    for view in views {
                        if let Some(object) = view.as_object_mut() {
                            object.remove("actions");
                        }
                    }
                }
                Ok(app)
            }
            Role::Builder { revision } => {
                let mut app = self
                    .store
                    .run(Operation::ReadApp {
                        id: self.id.clone(),
                    })
                    .await
                    .map_err(|_| DENIED)?;
                if app["revision"] != revision {
                    return Err(DENIED);
                }
                let key = if app["draft"].is_null() {
                    "current"
                } else {
                    "draft"
                };
                Ok(json!({"revision":revision,"definition":app[key].take()}))
            }
        }
    }

    pub(super) async fn call(&self, name: &str, args: Value) -> Result<Vec<Value>, String> {
        if !self.allowed() || !args.is_object() || args.to_string().len() > 32 * 1024 {
            return Err(DENIED.into());
        }
        let data = match (self.role, name) {
            (_, name)
                if name == self.role.tool().0 && args.as_object().is_some_and(|a| a.is_empty()) =>
            {
                self.read().await?
            }
            (Role::Assistant { .. }, "app_propose_changes") if self.writable() => {
                self.stage(args)?
            }
            (Role::Assistant { published }, "app_query" | "app_get") => {
                // Bound database work and the number of retained cursors per request.
                if self.reads.fetch_add(1, Ordering::Relaxed) >= 64 {
                    return Err(DENIED.into());
                }
                // Only one record read per grant may enter the shared store.
                // A request waiting behind it can lose access in the meantime.
                let mut pages = self.pages.lock().await;
                if !self.allowed() {
                    return Err(DENIED.into());
                }
                if name == "app_query" {
                    self.query(published, args, &mut pages).await?
                } else {
                    self.get(published, args).await?
                }
            }
            _ => return Err(DENIED.into()),
        };
        let result = json_block(&data);
        // A caller can already hold the grant while the database is busy.
        if !self.allowed() {
            return Err(DENIED.into());
        }
        Ok(vec![result])
    }
}

struct Access<'a> {
    tools: &'a Tools,
    token: String,
    grant: Arc<Grant>,
}

impl Drop for Access<'_> {
    fn drop(&mut self) {
        self.grant.active.store(false, Ordering::Release);
        self.tools
            .grants
            .lock()
            .expect("lock poisoned")
            .remove(&self.token);
    }
}

impl Tools {
    fn app(&self, store: Store, id: String, role: Role) -> Access<'_> {
        let grant = Arc::new(Grant {
            store,
            id,
            role,
            active: AtomicBool::new(false),
            refused: Default::default(),
            reads: AtomicUsize::new(0),
            pages: Default::default(),
            settings: Default::default(),
            pending: Default::default(),
        });
        Access {
            tools: self,
            token: self.register(Scope::App(grant.clone())),
            grant,
        }
    }
}

/// Run one fresh provider session. The trusted caller chooses the app and role.
/// Dropping this future cancels the request. No provider session ID is returned.
pub async fn ask(
    state: &AppState,
    provider: &str,
    id: String,
    role: Role,
    prompt: String,
) -> Result<Answer, &'static str> {
    if prompt.trim().is_empty()
        || prompt.len() > 32_000
        || !matches!(tuki_protocol::agent_of(provider), "claude" | "codex")
    {
        return Err(DENIED);
    }
    let url = state.mcp_url.clone().ok_or(DENIED)?;
    let access = state
        .tools
        .app(state.storage.clone().ok_or(DENIED)?, id, role);
    let mut shutdown = state.shutdown.clone();
    let deadline = std::time::Instant::now() + Duration::from_secs(120);
    let grant = access.grant.clone();
    let request = async {
        grant.load_settings().await?;
        grant.read().await?;
        let folder = Folder::new()?;
        let mut launch = crate::adapter_launch(state, provider, folder.0.clone())
            .await
            .map_err(|_| DENIED)?
            .ok_or(DENIED)?;
        launch.mcp = Some((url, access.token.clone()));
        let ready = async move {
            access.grant.read().await?;
            access.grant.active.store(true, Ordering::Release);
            Ok(access)
        };
        let answer = agent::apps::ask(
            launch,
            prompt,
            ready,
            grant.refused.clone(),
            grant.definitions().len(),
        )
        .await
        .map_err(|_| DENIED)?;
        grant.read().await?;
        Ok(answer)
    };
    let text = tokio::select! {
        biased;
        _ = shutdown.wait_for(|stop| *stop) => Err(DENIED),
        result = tokio::time::timeout(Duration::from_secs(120), request) => result.unwrap_or(Err(DENIED)),
    }?;
    // Once submitted, the writer decides whether cancellation preceded commit.
    let changes = grant.finish(shutdown, deadline).await?;
    Ok(Answer { text, changes })
}

// Never point a provider at a project or at a preceding request's directory.
struct Folder(std::path::PathBuf);
impl Folder {
    fn new() -> Result<Self, &'static str> {
        let path = std::env::temp_dir().join(format!("tuki-turn-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).map_err(|_| DENIED)?;
        Ok(Self(path))
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

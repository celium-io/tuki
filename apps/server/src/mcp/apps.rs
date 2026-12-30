//! Only a trusted app request may issue a grant. Ordinary conversations never receive one.
use super::{Scope, Tools, json_block};
use crate::{
    AppState, agent,
    storage::{AppOperation, AppResult, Store},
};
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use std::time::Duration;

mod builder;
mod query;
mod writes;
use crate::storage::app_writes::{Plan, Settings};
pub use writes::{Answer, Outcome, Review};
#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use tests::writes::pending_review;

const DENIED: &str = "App access unavailable.";

/// An assistant follows the whole published app. A builder must be explicitly
/// started against the current editor revision, including any unpublished draft.
#[derive(Clone)]
pub enum Role {
    Assistant { id: String, published: i64 },
    Builder { id: String, revision: i64 },
    NewApp,
}

impl Role {
    fn tool(&self) -> (&'static str, &'static str) {
        match self {
            Self::Assistant { .. } => ("app_describe", "Describe all views in the published app."),
            Self::NewApp | Self::Builder { .. } => (
                "app_read_draft",
                "Read the editable definition without records.",
            ),
        }
    }
}

pub(super) struct Grant {
    store: Store,
    role: Role,
    active: AtomicBool,
    refused: Arc<AtomicBool>,
    reads: AtomicUsize,
    pages: tokio::sync::Mutex<query::Pages>,
    settings: std::sync::OnceLock<Settings>,
    pending: std::sync::Mutex<Option<Plan>>,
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
        if self.is_builder() {
            tools.extend(builder::tools());
        } else {
            tools.extend(query::tools());
            if self.writable() {
                tools.push(writes::tool());
            }
        }
        tools
    }

    async fn read(&self) -> Result<Value, &'static str> {
        match &self.role {
            Role::NewApp => Ok(json!({"definition":null})),
            Role::Assistant { id, published } => {
                let AppResult::Definition(definition) = self
                    .store
                    .app(AppOperation::DescribeApp {
                        id: id.clone(),
                        published: *published,
                    })
                    .await
                    .map_err(|_| DENIED)?
                else {
                    return Err(DENIED);
                };
                let mut app = json!({"name":definition.name(),"version":published,"views":definition.visible_views()});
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
            Role::Builder { id, revision } => {
                let app = self.store.read_app(id.clone()).await.map_err(|_| DENIED)?;
                if app.revision != *revision {
                    return Err(DENIED);
                }
                Ok(json!({"revision":revision,"definition":app.draft.or(app.current)}))
            }
        }
    }

    pub(super) fn is_builder(&self) -> bool {
        !matches!(self.role, Role::Assistant { .. })
    }

    #[cfg(test)]
    async fn call(&self, name: &str, args: Value) -> Result<Vec<Value>, String> {
        let raw = serde_json::value::to_raw_value(&json!({"params":{"arguments":args}})).unwrap();
        self.call_wire(name, args, Some(&raw), "test-request-token")
            .await
    }

    pub(super) async fn call_wire(
        &self,
        name: &str,
        args: Value,
        raw: Option<&serde_json::value::RawValue>,
        token: &str,
    ) -> Result<Vec<Value>, String> {
        let limit = match (&self.role, name) {
            (Role::NewApp | Role::Builder { .. }, "app_preview_draft" | "app_propose_draft") => {
                crate::app_definition::MAX_BYTES + 32
            }
            _ => 32 * 1024,
        };
        if !self.allowed() || !args.is_object() {
            return Err(DENIED.into());
        }
        // Never persist a request's own bearer token in a draft or record.
        let encoded = args.to_string();
        if encoded.len() > limit || encoded.contains(token) {
            return Err(DENIED.into());
        }
        let data = match (&self.role, name) {
            (_, name)
                if name == self.role.tool().0 && args.as_object().is_some_and(|a| a.is_empty()) =>
            {
                self.read().await?
            }
            (Role::Assistant { .. }, "app_propose_changes") if self.writable() => {
                self.stage(args)?
            }
            (Role::NewApp | Role::Builder { .. }, "app_preview_draft" | "app_propose_draft") => {
                self.build(raw.ok_or(DENIED)?.get(), name == "app_propose_draft")
                    .await?
            }
            (Role::Assistant { published, .. }, "app_query" | "app_get") => {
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
                    self.query(*published, args, &mut pages).await?
                } else {
                    self.get(*published, args).await?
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
    fn app(&self, store: Store, role: Role) -> Access<'_> {
        let grant = Arc::new(Grant {
            store,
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

/// Viewer choices fixed before starting the app session.
pub(crate) struct ChatTurn {
    pub exchange: tuki_protocol::AppExchange,
    pub revision: i64,
    pub view: String,
    pub selection: Vec<tuki_protocol::AppRowKey>,
    pub command: Vec<String>,
}

/// Run one fresh provider session. The trusted caller chooses the app and role.
/// Dropping this future cancels the request. No provider session ID is returned.
pub async fn ask(
    state: &AppState,
    provider: &str,
    role: Role,
    prompt: String,
) -> Result<Answer, &'static str> {
    run(state, provider, role, prompt, None, None)
        .await?
        .finish()
        .await
}

pub(crate) async fn chat(
    state: &AppState,
    role: Role,
    prompt: String,
    turn: ChatTurn,
) -> Result<Prepared, &'static str> {
    run(state, "scripted", role, prompt, Some(turn), None).await
}

/// Builder conversations return an editable suggestion. Only a separate viewer
/// command can save it. Never submit the staged plan on this path.
pub(crate) async fn suggest(
    state: &AppState,
    role: Role,
    prompt: String,
    command: Vec<String>,
) -> Result<tuki_protocol::AppSuggestion, &'static str> {
    if matches!(role, Role::Assistant { .. }) {
        return Err(DENIED);
    }
    let prepared = run(state, "scripted", role, prompt, None, Some(command)).await?;
    let grant = prepared.grant;
    if grant.refused.load(Ordering::Acquire) {
        return Err(DENIED);
    }
    let definition = match grant.pending.lock().expect("proposal").take() {
        Some(Plan::NewDraft(d) | Plan::EditDraft { definition: d, .. }) => Some(d.into_design()),
        Some(Plan::Records(_)) => return Err(DENIED),
        None => None,
    };
    let suggestion = tuki_protocol::AppSuggestion {
        answer: prepared.text,
        definition,
    };
    let original = json!(suggestion);
    let mut filtered = original.clone();
    crate::runtime::agent_tools::secrets::redact(&mut filtered);
    if filtered != original || suggestion.answer.len() > 32_000 {
        return Err(DENIED);
    }
    Ok(suggestion)
}

async fn run(
    state: &AppState,
    provider: &str,
    role: Role,
    prompt: String,
    mut turn: Option<ChatTurn>,
    builder: Option<Vec<String>>,
) -> Result<Prepared, &'static str> {
    if prompt.trim().is_empty()
        || prompt.len() > 32_000
        || (turn.is_none()
            && builder.is_none()
            && !matches!(tuki_protocol::agent_of(provider), "claude" | "codex"))
    {
        return Err(DENIED);
    }
    let url = state.mcp_url.clone().ok_or(DENIED)?;
    let access = state.tools.app(state.storage.clone().ok_or(DENIED)?, role);
    let mut shutdown = state.shutdown.clone();
    let deadline = std::time::Instant::now() + Duration::from_secs(120);
    let grant = access.grant.clone();
    let request = async {
        grant.load_settings().await?;
        grant.read().await?;
        let folder = Folder::new()?;
        let mut launch = if let Some(command) = builder {
            if !cfg!(debug_assertions) || !grant.is_builder() {
                return Err(DENIED);
            }
            crate::base_launch(state, folder.0.clone(), command)
        } else if let Some(turn) = turn.as_mut() {
            if !cfg!(debug_assertions)
                || grant.settings.get().ok_or(DENIED)?.revision != turn.revision
            {
                return Err(DENIED);
            }
            // Only the explicit test command. Never fall through to a configured account.
            crate::base_launch(state, folder.0.clone(), std::mem::take(&mut turn.command))
        } else {
            crate::adapter_launch(state, provider, folder.0.clone())
                .await
                .map_err(|_| DENIED)?
                .ok_or(DENIED)?
        };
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
    if let Some(mut turn) = turn {
        let mut filtered = json!(text);
        crate::runtime::agent_tools::secrets::redact(&mut filtered);
        if filtered != text || text.len() > 32_000 {
            return Err(DENIED);
        }
        turn.exchange.answer = text.clone();
        if let Some(Plan::Records(batch)) = grant.pending.lock().expect("proposal").as_mut() {
            if turn.exchange.scope == tuki_protocol::AppScope::Selected {
                batch.selection = Some((turn.view, turn.selection));
            }
            batch.exchange = Some(Box::new(turn.exchange));
        }
    }
    Ok(Prepared {
        grant,
        shutdown,
        deadline,
        text,
    })
}

// The viewer can stop the provider until the request enters Saving. After
// that point the caller must await the transaction, even on disconnect.
pub(crate) struct Prepared {
    grant: Arc<Grant>,
    shutdown: tokio::sync::watch::Receiver<bool>,
    deadline: std::time::Instant,
    text: String,
}

impl Prepared {
    pub(crate) async fn finish(self) -> Result<Answer, &'static str> {
        let changes = self.grant.finish(self.shutdown, self.deadline).await?;
        Ok(Answer {
            text: self.text,
            changes,
        })
    }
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

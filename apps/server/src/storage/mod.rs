//! Domain operations shared by the session runtime and registry.
pub mod app_writes;
pub mod sqlite;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tuki_protocol::{ProfileTotals, ProfileTurn};

/// Only finished turns are durable in this aggregate. The recorder overlays
/// the active clock and any writes waiting for a retry after a page read.
#[derive(Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct ProfileCheckpoint {
    pub totals: ProfileTotals,
    pub revision: u64,
    pub end: Option<u64>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ProfilePage {
    pub completed: ProfileCheckpoint,
    pub rows: Vec<ProfileTurn>,
    pub active: Option<ProfileTurn>,
    pub before_found: bool,
}

/// Replace only the changed suffix of a turn. A rejected prompt retracts its
/// provisional recording without affecting any neighboring turn.
#[derive(Clone)]
pub struct ProfileWrite {
    pub turn: tuki_protocol::ProfileTurn,
    pub from: usize,
    pub spans: Vec<tuki_protocol::ProfileSpan>,
    pub discard: bool,
}

pub(crate) fn check_profile_id(id: &str) -> Result<()> {
    let turn = uuid::Uuid::parse_str(id)?;
    if turn.get_version_num() != 4 || turn.to_string() != id {
        return Err("Invalid activity turn ID".into());
    }
    Ok(())
}

/// Only a published app can discard a draft or restore an earlier version.
pub enum AppChange {
    SaveDraft(crate::app_definition::Definition),
    DiscardDraft,
    RecoverDraft { revision: i64 },
    Publish,
    Restore { version: i64 },
}

pub enum RecordOperation {
    Create(Value),
    Read {
        id: String,
    },
    List(RecordQuery),
    Summary {
        filters: Vec<RecordFilter>,
        field: Option<String>,
    },
    Change {
        id: String,
        expected: i64,
        change: RecordChange,
    },
}

pub enum RecordChange {
    Edit {
        set: serde_json::Map<String, Value>,
        clear: Vec<String>,
    },
    SetFlag {
        field: String,
        value: bool,
    },
    Delete,
    Restore,
    Purge,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RecordFilter {
    pub field: String,
    pub op: Comparison,
    pub value: Value,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Comparison {
    Eq,
    Contains,
    Lt,
    Lte,
    Gt,
    Gte,
}

#[derive(Clone, Default)]
pub struct RecordQuery {
    pub trash: bool,
    pub filters: Vec<RecordFilter>,
    pub sort: Option<RecordSort>,
    pub after: Option<RecordCursor>,
    pub limit: Option<u32>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RecordSort {
    pub field: String,
    pub descending: bool,
}

pub use tuki_protocol::AppRowKey as RecordCursor;

pub struct SourceRequest {
    pub target: tuki_protocol::AppTarget,
    pub revision: String,
    pub now: i64,
    pub access: std::sync::Weak<()>,
    pub shutdown: tokio::sync::watch::Receiver<bool>,
    pub deadline: std::time::Instant,
    pub action: SourceAction,
}

pub type SourceRows =
    std::collections::BTreeMap<String, std::collections::BTreeMap<String, tuki_protocol::AppValue>>;
pub enum SourceAction {
    Read,
    Preview(tuki_protocol::AppSource, SourceRows),
    Apply(
        tuki_protocol::AppSource,
        SourceRows,
        tuki_protocol::AppImport,
    ),
    Refresh(SourceRows),
    Failed,
    Pause,
    Disconnect,
}

pub enum AppOperation {
    DueSource(i64),
    Source(Box<SourceRequest>),
    SaveAppExchange {
        app: String,
        published: i64,
        exchange: tuki_protocol::AppExchange,
    },
    AppSettings {
        app: String,
    },
    SetAppSettings {
        app: String,
        expected: i64,
        policy: app_writes::Policy,
    },
    SubmitAppChanges(app_writes::Submission),
    Records {
        app: String,
        published: i64,
        view: String,
        operation: RecordOperation,
    },
    CreateApp {
        definition: crate::app_definition::Definition,
    },
    Apps {
        after: Option<String>,
    },
    DescribeApp {
        id: String,
        published: i64,
    },
    ReadApp {
        id: String,
    },
    DraftHistory {
        id: String,
    },
    AppHistory {
        id: String,
        before: Option<i64>,
    },
    ReadAppVersion {
        id: String,
        version: i64,
    },
    ChangeApp {
        id: String,
        expected: i64,
        change: AppChange,
    },
    Chat {
        conversation: Option<String>,
        target: tuki_protocol::AppTarget,
        before: Option<String>,
        selection: Vec<tuki_protocol::AppRowKey>,
        revision: Option<i64>,
    },
    CheckView(tuki_protocol::AppTarget),
}

#[derive(Serialize)]
pub struct CatalogEntry {
    #[serde(flatten)]
    pub summary: tuki_protocol::AppSummary,
    pub created: i64,
}

#[derive(Serialize)]
pub struct ProjectedRow {
    #[serde(flatten)]
    pub row: tuki_protocol::AppRow,
    pub trashed: bool,
}

#[derive(Serialize)]
pub struct AppDocument {
    pub id: String,
    pub created: i64,
    pub revision: i64,
    pub published: Option<i64>,
    pub current: Option<crate::app_definition::Definition>,
    pub draft: Option<crate::app_definition::Definition>,
}

#[cfg_attr(test, derive(Serialize), serde(untagged))]
pub enum AppResult {
    Source(Box<tuki_protocol::AppSourcePage>),
    DueSource(tuki_protocol::AppTarget, Box<tuki_protocol::AppSourceState>),
    Catalog(Vec<CatalogEntry>),
    Document(AppDocument),
    Receipt(tuki_protocol::AppReceipt),
    Settings(app_writes::Settings),
    Chat {
        conversations: Vec<tuki_protocol::AppConversation>,
        settings: app_writes::Settings,
        history: Vec<tuki_protocol::AppExchange>,
    },
    Rows {
        items: Vec<ProjectedRow>,
        next: Option<tuki_protocol::AppRowKey>,
    },
    Row(ProjectedRow),
    Applied(app_writes::Applied),
    Review(app_writes::Preview),
    Definition(crate::app_definition::Definition),
    Data(Value),
    Done,
}

// Keep the rate limit independent of thread deletion without retaining repository names.
pub struct PullWake {
    pub pull: [u8; 32],
    pub at: u64,
}

pub enum Operation {
    CanWakePull(PullWake),
    ReadBoard {
        thread: String,
    },
    // Threads whose board has requests or linked readers.
    SharedBoards,
    WriteBoard {
        thread: String,
        previous: Option<String>,
        board: Option<Value>,
    },
    Workflows,
    SaveWorkflow {
        workflow: Value,
        delivery: Option<String>,
        // Every new delegated conversation belongs to the same durable checkpoint.
        children: Vec<(Value, Value, Vec<Value>)>,
    },
    WorkflowDelivery {
        id: String,
        digest: String,
    },
    DeleteWorkflow {
        id: String,
    },
    Schedules,
    SaveSchedule {
        task: Value,
        run: Option<(Value, Value)>,
    },
    DeleteSchedule {
        id: String,
    },
    SaveConversation {
        pull_wake: Option<PullWake>,
        folder: Option<tuki_protocol::ProjectFolder>,
        fork: Option<(Value, Option<Value>)>,
        thread: Value,
        outbox: Option<Value>,
        entries: Vec<Value>,
        profile: Vec<ProfileWrite>,
    },
    SaveTaskBlockers {
        thread: String,
        position: i64,
        task: String,
        blockers: Vec<String>,
    },
    Projects,
    ProjectFolders,
    ProjectResources {
        project: String,
    },
    SaveProjectResource {
        project: String,
        root: String,
        key: String,
        data: Option<tuki_protocol::ProjectResource>,
        previous: Option<String>,
    },
    HomeDraft {
        request: String,
        fingerprint: String,
    },
    CreateHomeDraft {
        request: String,
        fingerprint: String,
        thread: Value,
        folder: Option<tuki_protocol::ProjectFolder>,
    },
    RegisterFolder {
        folder: tuki_protocol::ProjectFolder,
        thread: Option<Value>,
    },
    PromoteScratch {
        folder: tuki_protocol::ProjectFolder,
    },
    AddProject {
        root: String,
    },
    UnregisterProject {
        root: String,
        preferences: Value,
        managed: bool,
    },
    ManagedWorktrees,
    BindWorktree {
        project_id: String,
        preferences: Option<Value>,
        thread: Value,
        outbox: Option<Value>,
        entries: Vec<Value>,
        created: bool,
        profile: Vec<ProfileWrite>,
    },
    Agents,
    SaveAgent {
        id: String,
        agent: Value,
    },
    UninstallAgent {
        id: String,
        preferences: Value,
    },
    LoadAgentAccounts,
    SaveAgentAccount {
        id: String,
        account: Value,
    },
    RemoveAgentAccount {
        id: String,
        preferences: Value,
    },
    RetiredAgents,
    RetireCandidate {
        id: String,
        install_id: String,
    },
    ForgetRetiredAgent {
        install_id: String,
    },
    Preferences,
    SavePreferences {
        value: Value,
    },
    PauseAutomations {
        preferences: Value,
        schedules: Vec<Value>,
        workflows: Vec<Value>,
    },
    Accounts,
    SaveAccount {
        provider: String,
        root: String,
        account: Value,
    },
    Threads,
    LoadProfile {
        thread_id: String,
        before: Option<String>,
        turn: Option<String>,
        limit: u32,
    },
    BackupProfile {
        thread_id: String,
    },
    Histories {
        ids: Vec<String>,
    },
    Entries {
        id: String,
    },
    Outbox {
        id: String,
    },
    Usage {
        start: i64,
    },
    SaveUsage {
        usage: Value,
    },
    Truncate {
        thread: Value,
        outbox: Option<Value>,
        notice: Option<Value>,
        positions: Vec<i64>,
    },
    Recover {
        thread: Value,
        position: i64,
        entry: Value,
        outbox: Value,
    },
    CreateSideChat {
        thread: Value,
        outbox: Value,
        consumed_revision: Option<u32>,
    },
    UpdateThreadFields(Vec<(String, Value)>),
    ArchiveThreads {
        ids: Vec<String>,
        boards: BoardVersions,
        owner: String,
        archived: bool,
        replacement: Option<(tuki_protocol::ProjectFolder, Value)>,
    },
    Remove {
        ids: Vec<String>,
        boards: BoardVersions,
        parent: Option<String>,
        replacement: Option<(tuki_protocol::ProjectFolder, Value)>,
    },
    ImportThread {
        thread: Value,
        entries: Vec<Value>,
        outbox: Option<Value>,
        usage: Vec<Value>,
    },
    Imported {
        source: String,
    },
    MarkImported {
        source: String,
    },
}

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
pub trait Storage: Send {
    fn execute(&mut self, op: Operation) -> Result<Value>;
    fn app(&mut self, op: AppOperation) -> Result<AppResult>;
}

#[derive(Clone)]
pub struct Store(Arc<Mutex<Box<dyn Storage>>>);
impl Store {
    pub fn new(db: impl Storage + 'static) -> Self {
        Self(Arc::new(Mutex::new(Box::new(db))))
    }

    #[cfg(test)]
    pub(crate) fn in_memory() -> Self {
        Self::new(sqlite::Sqlite::open(std::path::Path::new(":memory:")).expect("test database"))
    }

    pub async fn run(&self, op: Operation) -> Result<Value> {
        self.with(move |db| db.execute(op)).await
    }

    pub async fn app(&self, op: AppOperation) -> Result<AppResult> {
        self.with(move |db| db.app(op)).await
    }

    pub(crate) async fn read_app(&self, id: String) -> Result<AppDocument> {
        let AppResult::Document(app) = self.app(AppOperation::ReadApp { id }).await? else {
            return Err("Missing app document".into());
        };
        Ok(app)
    }

    async fn with<T: Send + 'static>(
        &self,
        run: impl FnOnce(&mut dyn Storage) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let inner = self.0.clone();
        tokio::task::spawn_blocking(move || {
            let mut db = inner.lock().map_err(|_| "storage lock poisoned")?;
            run(db.as_mut())
        })
        .await?
    }
}

#[cfg(test)]
impl Store {
    pub(crate) async fn app_json(&self, op: AppOperation) -> Result<Value> {
        Ok(serde_json::to_value(self.app(op).await?)?)
    }
}
#[cfg(test)]
impl sqlite::Sqlite {
    pub(crate) fn app_json(&mut self, op: AppOperation) -> Result<Value> {
        Ok(serde_json::to_value(self.app(op)?)?)
    }
}

pub(crate) type BoardVersions = std::collections::BTreeMap<String, Option<[u8; 32]>>;

pub(crate) fn board_version(data: &str) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    Sha256::digest(data).into()
}

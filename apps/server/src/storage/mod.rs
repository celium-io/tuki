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
    SaveDraft(Vec<u8>),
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

#[derive(Clone, Deserialize)]
pub struct RecordCursor {
    pub id: String,
    pub revision: i64,
}

pub enum Operation {
    AppChatHistory {
        app: String,
        published: i64,
        before: Option<String>,
    },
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
        definition: Vec<u8>,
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
        folder: Option<tuki_protocol::ProjectFolder>,
        fork: Option<Value>,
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
    OrganizeThreads {
        changes: Vec<(String, Option<Value>)>,
        state: Option<Value>,
    },
    ArchiveThreads {
        ids: Vec<String>,
        owner: String,
        archived: bool,
        replacement: Option<(tuki_protocol::ProjectFolder, Value)>,
    },
    Remove {
        ids: Vec<String>,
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
}

#[derive(Clone)]
pub struct Store(Arc<Mutex<Box<dyn Storage>>>);
impl Store {
    pub fn new(db: impl Storage + 'static) -> Self {
        Self(Arc::new(Mutex::new(Box::new(db))))
    }
    pub async fn run(&self, op: Operation) -> Result<Value> {
        let inner = self.0.clone();
        tokio::task::spawn_blocking(move || {
            inner
                .lock()
                .map_err(|_| "storage lock poisoned")?
                .execute(op)
        })
        .await?
    }
}

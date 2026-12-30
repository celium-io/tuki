//! Named /client commands. Agent and browser sockets have separate schemas.
use super::{ClientMessage, PromptImage};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
mod apps;
mod boards;
mod commands;
mod github;
mod hosts;
mod profile;
mod project;
mod viewer;
mod workflows;
pub use apps::*;
pub use boards::*;
pub use commands::*;
pub use github::*;
pub use hosts::*;
pub use profile::*;
pub use project::*;
pub use viewer::*;
pub use workflows::*;

/// Registry identity shared by setup, installation and backup validation.
pub fn valid_agent_id(id: &str) -> bool {
    matches!(id, "claude" | "codex")
        || id.strip_prefix("registry-").is_some_and(|name| {
            (1..=80).contains(&name.len())
                && !name.starts_with('-')
                && name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

/// One installed agent can hold several sign-ins. Every account after the first
/// has the agent's ID, `~` and a key of its own.
pub fn agent_of(provider: &str) -> &str {
    provider
        .split_once('~')
        .map_or(provider, |(agent, _)| agent)
}

/// Sent on request, never to a paired phone. The sign-in label can name a person.
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct AgentAccountStatus {
    pub id: String,
    /// Null for the account that uses the agent's own settings folder.
    pub folder: Option<String>,
    /// Tuki created the folder and may delete it.
    pub managed: bool,
    /// What the agent last reported. Null before Tuki has asked.
    pub state: Option<String>,
    pub quota: Vec<String>,
    /// Another account of this agent that reports the same sign-in.
    pub same_as: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum ProjectFolderKind {
    External,
    Managed,
    Linked,
    Worktree,
    Scratch,
}

/// The project groups conversations. The exact root still scopes file access.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct ProjectFolder {
    pub id: Option<String>,
    pub name: String,
    pub root: String,
    pub primary: bool,
    pub kind: ProjectFolderKind,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ProjectEdit {
    pub revision: String,
    pub instructions: String,
    pub memory: String,
    pub notes: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum ResourceCategory {
    Issue,
    Pull,
    Documentation,
    Website,
    File,
    Folder,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum ResourceSource {
    Thread,
    Created,
    Agent,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct ProjectResource {
    pub revision: String,
    pub category: ResourceCategory,
    pub target: String,
    pub title: String,
    pub description: String,
    pub source: ResourceSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub root: Option<String>,
}

/// Private response to the requesting viewer. Never part of a workspace snapshot.
#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ProjectContext {
    pub revision: String,
    pub instructions: String,
    pub memory: String,
    pub notes: String,
    pub directory: String,
    pub applied: bool,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkspaceTools {
    pub revision: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct IdleAgent {
    pub id: String,
    pub title: String,
    pub granted: bool,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct IdleAgentReview {
    pub revision: String,
    pub threads: Vec<IdleAgent>,
}

/// Only the requesting viewer receives this catalog. A missing ID means the
/// agent reported a skill without a local file Tuki can safely preview.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ContextEntry {
    pub name: String,
    pub description: String,
    pub source: String,
    pub path: Option<String>,
    pub resolved_path: Option<String>,
    pub id: Option<String>,
}

#[derive(Debug, Default, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ContextCatalog {
    pub skills: Vec<ContextEntry>,
    pub skills_reported: bool,
    pub instructions: Vec<ContextEntry>,
    pub memory: Vec<ContextEntry>,
    pub limited: bool,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ContextPreview {
    pub text: String,
    pub truncated: bool,
}

/// A private review issued to one viewer. Only opaque item IDs are accepted back.
#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ContextImport {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub scope: String,
    pub source: String,
    pub selected: bool,
    pub blocked: bool,
    pub detail: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ContextUnifier {
    pub revision: String,
    pub directory: String,
    pub enabled: bool,
    pub agents: Vec<String>,
    /// Extra Claude Code and Codex accounts that can share contexts.
    pub accounts: Vec<String>,
    pub automatic: bool,
    pub items: Vec<ContextImport>,
    pub warnings: Vec<String>,
}

/// Public metadata only. A credential never appears in a workspace snapshot.
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct SecretRequest {
    pub request_id: String,
    pub label: String,
    pub reason: String,
    #[ts(type = "number")]
    pub expires_at: u64,
}

/// Who predicts the next prompt. A chosen model receives the end of the
/// conversation, even when another agent runs the thread.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum PromptSuggestions {
    Off,
    #[default]
    Agent,
    Model {
        provider: String,
        model: String,
    },
}

#[derive(Debug, Copy, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AgentMessages {
    Off,
    OnRequest,
    Automatic,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct AgentMessageRequest {
    pub request_id: String,
    pub target_id: String,
    pub title: String,
    pub provider: String,
    pub message: String,
    pub attachments: Vec<String>,
    pub output_schema: Option<String>,
}

/// Partial changes to shared defaults. Per-project overrides have their own
/// commands so an older viewer cannot replace another project's settings.
#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct PreferencePatch {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_workflows: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_scheduled_tasks: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_contexts: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_apps: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_thread_profiler: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_pinned_phrases: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_home: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub home_layout: Option<Vec<HomePlacement>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_resume: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_links_externally: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_browser_access: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_workspace_tools: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_messages: Option<AgentMessages>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<u8>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub send_key: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_suggestions: Option<PromptSuggestions>,
}

/// A part of Home. Viewers fill each one from the thread summaries they already have.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum HomeSection {
    Prompt,
    Attention,
    Running,
    Recent,
}

/// One section in the order shown. Viewers show sections missing from a saved
/// layout last, so an older layout never hides a newer section.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct HomePlacement {
    pub section: HomeSection,
    pub hidden: bool,
}

/// Named colors let each viewer keep icons readable in its own theme.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum IconColor {
    Default,
    Red,
    Orange,
    Yellow,
    Green,
    Teal,
    Blue,
    Purple,
    Pink,
}

/// The editable part of a pinned phrase. The slot is its number key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct PhraseContent {
    pub slot: u8,
    pub text: String,
    /// A Lucide icon name in kebab case.
    pub icon: String,
    pub color: IconColor,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct PinnedPhrase {
    pub id: String,
    pub revision: String,
    pub content: PhraseContent,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "action", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum PhoneAction {
    List,
    Pair,
    PairWorkspace { terminal: bool },
    Revoke { id: String },
    Forget,
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum PushPlatform {
    Ios,
    Android,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct MessageMatch {
    pub thread_id: String,
    #[ts(type = "number")]
    pub position: i64,
    pub excerpt: String,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct SuggestionLaunch {
    #[ts(type = "number")]
    pub position: i64,
    #[ts(type = "number")]
    pub time: u64,
    pub reply: String,
    pub line: u32,
    pub prompt: String,
    pub root: String,
    pub project_id: String,
    pub provider: String,
    pub revision: Option<String>,
    pub model: Option<String>,
    pub isolated: bool,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
}

// Do not derive Debug on commands carrying credentials.
#[derive(Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkspaceCommand {
    ReviewIdleAgents,
    DisconnectIdleAgents {
        revision: String,
    },
    Apps {
        action: AppCommand,
    },
    Board {
        thread_id: String,
        action: BoardAction,
    },
    RemoteChoices {
        thread_id: String,
        host: String,
    },
    RunRemote {
        thread_id: String,
        run: RemoteRun,
    },
    RemoteResult {
        thread_id: String,
        host: String,
        task_id: String,
    },
    Phones {
        #[serde(flatten)]
        #[ts(flatten)]
        action: PhoneAction,
    },
    Hosts {
        #[serde(flatten)]
        #[ts(flatten)]
        action: HostAction,
    },
    RegisterPush {
        platform: PushPlatform,
        token: String,
    },
    SearchMessages {
        thread_id: String,
        root: String,
        query: String,
    },
    TaskGraph {
        thread_id: String,
        root: String,
    },
    HostResources {
        thread_id: String,
        root: String,
    },
    DraftTask {
        thread_id: String,
        root: String,
        owner_id: String,
        task_id: String,
        revision: String,
    },
    EditWork {
        thread_id: String,
        root: String,
        owner_id: String,
        #[ts(optional)]
        expected_owner: Option<WorkOwner>,
        revision: String,
        edit: WorkEdit,
    },
    SetTaskBlocker {
        thread_id: String,
        root: String,
        task_id: String,
        blocker_id: String,
        blocked: bool,
        revision: String,
    },
    LoadProfile {
        thread_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        before_turn: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        turn: Option<String>,
        limit: u32,
    },
    LoadHistory {
        thread_id: String,
        before: u32,
        all: bool,
    },
    NewScratch {
        provider: Option<String>,
        draft: String,
    },
    CreateProject {
        name: String,
        git: bool,
    },
    PromoteScratch {
        thread_id: String,
        name: String,
    },
    LinkFolder {
        thread_id: String,
        project_id: String,
        root: String,
    },
    ProjectResources {
        project_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        offset: Option<u32>,
    },
    DismissResource {
        project_id: String,
        revision: String,
    },
    ProjectContext {
        thread_id: String,
        project_id: String,
    },
    SaveProjectContext {
        thread_id: String,
        project_id: String,
        #[serde(flatten)]
        #[ts(flatten)]
        edit: ProjectEdit,
    },
    ProjectActions {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        root: String,
        #[ts(optional)]
        checkout: Option<WorktreeTarget>,
        operation: ProjectActionCommand,
    },
    TrackRepository {
        thread_id: String,
        root: String,
        path: String,
    },
    UntrackRepository {
        thread_id: String,
        root: String,
        id: String,
    },
    Contexts {
        thread_id: String,
        provider: String,
    },
    ReadContext {
        thread_id: String,
        provider: String,
        id: String,
    },
    ReviewContexts,
    PreviewImport {
        revision: String,
        id: String,
    },
    SyncContexts {
        revision: String,
        items: Vec<String>,
        agents: Vec<String>,
        automatic: bool,
    },
    DisableContextSync {
        revision: String,
    },
    CodeCheckpoints {
        thread_id: String,
        root: String,
        action: CheckpointAction,
    },
    Github {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        repo: String,
        action: GithubAction,
    },
    DraftIssue {
        draft: GithubIssueDraft,
    },
    AnswerAgentMessage {
        thread_id: String,
        request_id: String,
        approve: bool,
    },
    AnswerGithub {
        thread_id: String,
        request_id: String,
        approve: bool,
    },
    SetWorkspaceTools {
        thread_id: String,
        revision: String,
        enabled: bool,
    },
    AnswerSecret {
        thread_id: String,
        request_id: String,
        value: String,
    },
    DeclineSecret {
        thread_id: String,
        request_id: String,
    },
    GenerateWorkflowKey {
        target: WorkflowTarget,
        rotate: bool,
    },
    CreateWorkflow {
        root: String,
        definition: WorkflowDefinition,
    },
    EditWorkflow {
        target: WorkflowTarget,
        definition: WorkflowDefinition,
    },
    SetWorkflowEnabled {
        target: WorkflowTarget,
        enabled: bool,
    },
    RunWorkflow {
        target: WorkflowTarget,
    },
    AnswerWorkflow {
        target: WorkflowTarget,
        run_id: String,
        step_id: String,
        approve: bool,
    },
    CancelWorkflow {
        target: WorkflowTarget,
        run_id: String,
    },
    DeleteWorkflow {
        target: WorkflowTarget,
        #[ts(optional)]
        discard_pending: Option<u32>,
    },
    CreateSchedule {
        spec: ScheduleSpec,
    },
    UpdateSchedule {
        id: String,
        revision: String,
        spec: ScheduleSpec,
    },
    SetScheduleEnabled {
        id: String,
        revision: String,
        enabled: bool,
    },
    RunSchedule {
        id: String,
        revision: String,
    },
    AcknowledgeSchedule {
        id: String,
        revision: String,
    },
    DeleteSchedule {
        id: String,
        revision: String,
    },
    Thread {
        thread_id: String,
        #[ts(optional, type = "number")]
        handoff_position: Option<i64>,
        action: ThreadAction,
    },
    NewSideChat {
        parent_id: String,
        #[ts(optional, type = "number")]
        handoff_position: Option<i64>,
        draft: String,
        command: Option<String>,
    },
    Ping,
    VisibleThreads {
        main: Option<String>,
        side: Option<String>,
    },
    WatchThread {
        thread_id: Option<String>,
    },
    ThreadImpact {
        thread_id: String,
        #[ts(optional)]
        settle: Option<bool>,
    },
    Worktrees {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        root: String,
    },
    CreateWorktree {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        root: String,
        branch: String,
        base: WorktreeBase,
        mode: WorktreeMode,
    },
    OpenWorktree {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        root: String,
        target: WorktreeTarget,
    },
    RemoveWorktree {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        root: String,
        target: WorktreeTarget,
    },
    CloseSideChat {
        thread_id: String,
    },
    ContinueThread {
        parent_id: String,
        provider: String,
        #[ts(optional, type = "number")]
        handoff_position: Option<i64>,
    },
    LaunchSuggestion {
        thread_id: String,
        suggestion: SuggestionLaunch,
    },
    NewThread {
        root: String,
        // Null selects the latest project or host default at creation time.
        provider: Option<String>,
        draft: String,
        parent_id: Option<String>,
    },
    RemoveProject {
        project_id: String,
        revision: String,
    },
    AddRoot {
        root: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        provider: Option<String>,
    },
    Projects,
    Agents,
    Browser,
    Usage {
        #[ts(type = "number")]
        start: i64,
    },
    PreloadModels {
        thread_id: String,
        provider: String,
    },
    SessionOptions {
        thread_id: String,
        target: SetupTarget,
        #[ts(optional, type = "number")]
        handoff_position: Option<i64>,
        directories: Vec<String>,
    },
    Account {
        #[ts(type = "unknown")]
        input: Value,
        operation: ClientMessage,
    },
    Release {
        id: String,
    },
    Visual {
        html: String,
    },
    ReleaseVisual {
        url: String,
    },
    Preferences {
        changes: PreferencePatch,
    },
    ReviewAgentSetting {
        id: String,
        undo: bool,
    },
    ResetPreferences,
    SetProjectDisplay {
        project_id: String,
        #[serde(
            default,
            deserialize_with = "project_override",
            skip_serializing_if = "Option::is_none"
        )]
        #[ts(optional)]
        title: Option<Option<String>>,
        #[serde(
            default,
            deserialize_with = "project_override",
            skip_serializing_if = "Option::is_none"
        )]
        #[ts(optional)]
        icon: Option<Option<String>>,
    },
    PinPhrase {
        content: PhraseContent,
    },
    EditPhrase {
        id: String,
        revision: String,
        content: PhraseContent,
    },
    UnpinPhrase {
        id: String,
        revision: String,
    },
    SetProjectProvider {
        root: String,
        provider: String,
    },
    ClearProjectProvider {
        root: String,
    },
    Enable {
        id: String,
        enabled: bool,
        revision: String,
    },
    SaveAgent {
        id: String,
        revision: Option<String>,
        #[ts(type = "unknown")]
        agent: Value,
    },
    UninstallAgent {
        id: String,
        revision: String,
    },
    CleanAgentFiles,
    AgentAccounts,
    AddAgentAccount {
        agent: String,
        name: String,
        // Null creates a folder in the Tuki profile.
        folder: Option<String>,
        // Explicit consent to try a provider with simulated isolation tests only.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        preview: Option<bool>,
    },
    RenameAgentAccount {
        id: String,
        // Null until the agent's first account gets a name.
        revision: Option<String>,
        name: String,
    },
    RemoveAgentAccount {
        id: String,
        revision: String,
        delete_folder: bool,
    },
    File {
        root: String,
        action: FileAction,
    },
    CancelGit {
        job: String,
    },
    SaveDocument {
        root: String,
        path: String,
        expected: String,
        text: String,
    },
    Query {
        #[ts(optional)]
        target: Option<RepositoryTarget>,
        root: String,
        query: WorkspaceQuery,
    },
    Git {
        #[ts(optional)]
        target: Option<RepositoryTarget>,
        root: String,
        action: GitAction,
    },
    Repository {
        #[ts(optional)]
        target: Option<RepositoryTarget>,
        root: String,
        action: RepositoryAction,
    },
    Terminal {
        command: TerminalCommand,
    },
    Imported {
        source: String,
    },
    MarkImported {
        source: String,
    },
    ImportPreferences {
        #[ts(type = "unknown")]
        value: Value,
    },
    ImportThread {
        #[ts(type = "unknown")]
        data: Value,
    },
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum RepositoryAction {
    Initialize,
    Inspect,
    History {
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        commit: Option<String>,
        snapshot: String,
        source: Option<String>,
        incoming: bool,
        skip: u32,
        path: Option<String>,
    },
    Clone {
        url: String,
        folder: String,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        job: Option<String>,
    },
    Update {
        snapshot: String,
        operation: GitOperation,
    },
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum GitOperation {
    Merge {
        source: String,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        job: Option<String>,
    },
    AbortMerge,
    ResolveConflict {
        path: String,
        choice: ConflictChoice,
    },
    CompleteMerge {
        #[ts(optional)]
        #[serde(
            default,
            rename = "allowMarkers",
            skip_serializing_if = "Option::is_none"
        )]
        #[ts(rename = "allowMarkers")]
        allow_markers: Option<bool>,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        job: Option<String>,
    },
    Fetch {
        remote: String,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        job: Option<String>,
    },
    Push {
        remote: String,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        job: Option<String>,
    },
    Pull {
        remote: String,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        job: Option<String>,
    },
    CreateBranch {
        name: String,
        from: String,
    },
    SwitchBranch {
        name: String,
    },
    RenameBranch {
        name: String,
    },
    DeleteBranch {
        name: String,
    },
    AddRemote {
        name: String,
        url: String,
    },
    SetRemote {
        name: String,
        url: String,
    },
    RemoveRemote {
        name: String,
    },
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct HistoryCommit {
    pub id: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct RepositoryHistory {
    pub commits: Vec<HistoryCommit>,
    pub more: bool,
    pub files: Vec<String>,
    pub patch: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ConflictFile {
    pub path: String,
    pub code: String,
    pub supported: bool,
    pub binary: bool,
    pub missing: bool,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum ConflictChoice {
    Working,
    Current,
    Incoming,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum GitProgress {
    Merge,
    Rebase,
    CherryPick,
    Revert,
    Apply,
    Conflicts,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct MergeState {
    pub operation: GitProgress,
    pub markers: Vec<String>,
    pub conflicts: Vec<ConflictFile>,
    pub can_abort: bool,
    pub ready: bool,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct RepositoryInfo {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merge: Option<MergeState>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ahead: Option<usize>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub behind: Option<usize>,
    pub snapshot: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub dirty: bool,
    pub branches: Vec<String>,
    pub tracking: Vec<String>,
    pub remotes: Vec<GitRemote>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct GitRemote {
    pub name: String,
    pub fetch: Option<String>,
    pub push: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum WorktreeMode {
    Child,
    Continue,
    MoveDraft,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorktreeBase {
    pub name: String,
    pub commit: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorktreeTarget {
    pub path: String,
    pub branch: Option<String>,
    pub head: String,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct WorktreeInfo {
    #[serde(flatten)]
    pub target: WorktreeTarget,
    pub current: bool,
    pub locked: bool,
    pub missing: bool,
    pub managed: bool,
    pub in_use: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub removal_blocker: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ThreadImpact {
    pub tasks: usize,
    pub unfinished: usize,
    pub remote_tasks: usize,
    pub subthreads: usize,
    pub checkout: Option<RetainedCheckout>,
    /// Linked threads that can open this thread's shared whiteboard. Omitted without one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub board_readers: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub settlement: Option<Settlement>,
}

#[derive(Debug, Serialize, TS, Default)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct Settlement {
    pub revision: String,
    pub needs_review: bool,
    pub tasks: Vec<SettlementTask>,
    pub repositories: Vec<SettlementRepository>,
    pub pulls: Vec<SettlementPull>,
    pub unknown: bool,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct SettlementTask {
    pub thread_id: String,
    pub title: String,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct SettlementRepository {
    pub thread_id: String,
    pub dirty: Option<bool>,
    pub ahead: Option<u32>,
    pub target: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct SettlementPull {
    pub repo: String,
    pub id: String,
    pub title: String,
    pub open: Option<bool>,
    pub base: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct RetainedCheckout {
    pub dirty: Option<bool>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct WorktreeList {
    pub bases: Vec<WorktreeBase>,
    pub checkouts: Vec<WorktreeInfo>,
    pub can_move_draft: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorktreeProposal {
    pub branch: Option<String>,
    pub base: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct SetupTarget {
    pub provider: String,
    pub workspace: String,
    #[ts(optional)]
    pub revision: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct SessionPreview {
    pub options: Vec<super::ConfigOption>,
    pub commands: Vec<super::SlashCommand>,
    pub legacy_mode: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct SessionSetup {
    pub instructions: String,
    pub replace: bool,
    pub directories: Vec<String>,
    #[ts(optional)]
    pub servers: Option<String>,
    #[ts(optional)]
    pub initial: Option<String>,
}

/// UTF-16 offsets refer to the plain draft, without any display labels.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct DraftFile {
    pub id: String,
    pub at: u32,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct ReviewedDraft {
    pub draft: String,
    pub files: Vec<DraftFile>,
    pub attachment_ids: Vec<String>,
    pub provider: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum PlanCommentSource {
    Pending {
        id: String,
    },
    Current {
        #[ts(type = "number")]
        position: i64,
        version: String,
    },
    Reviewed,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct PlanComment {
    pub id: String,
    pub revision: u32,
    pub source: PlanCommentSource,
    pub feedback: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct DraftInsertion {
    pub draft: String,
    pub at: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub before: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct Prompt {
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<PromptImage>,
    #[serde(
        default,
        rename = "fileOffsets",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub file_offsets: Option<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<String>,
    // Ordered ACP blocks with attachment bodies stored only in images.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown[]")]
    pub layout: Option<Vec<Value>>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct StashedPrompt {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum ThreadStatus {
    #[default]
    Idle,
    Starting,
    Ready,
    Working,
    Stopping,
    Rewinding,
}

/// A choice for a future turn, independent of the active provider configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct NextModel {
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub effort: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum ThreadOrganization {
    Active,
    Settled,
    Snoozed {
        #[ts(type = "number")]
        until: u64,
    },
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "protocol.ts")]
pub enum ThreadAction {
    SetOrganization {
        revision: String,
        #[ts(optional)]
        review: Option<String>,
        state: ThreadOrganization,
    },
    SelectThread,
    SetArchived {
        archived: bool,
    },
    DeleteThread,
    ReturnToParent {
        child_id: String,
    },
    ForkThread {
        cursor_id: Option<String>,
    },
    ImportSession {
        listing_id: String,
        session_id: String,
    },
    StashPrompt {
        draft: String,
    },
    AppendDiffComments {
        draft: String,
        feedback: String,
    },
    AppendPlanComments {
        draft: String,
        comments: Vec<PlanComment>,
    },
    RestoreStashedPrompt {
        id: String,
        draft: String,
    },
    DeleteStashedPrompt {
        id: String,
    },
    UseSuggestion {
        id: String,
    },
    HoldComposer {
        held: bool,
    },
    InsertDraftText {
        insertion: DraftInsertion,
        draft_generation: u32,
        draft_files: Vec<DraftFile>,
        text: String,
    },
    SetDraft {
        draft: String,
        // Required for typing. Reviewed replacements carry a complete precondition instead.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        draft_revision: Option<u32>,
        #[ts(optional)]
        reviewed: Option<ReviewedDraft>,
        // A reconnect may race a submit still being handled on the previous socket.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        draft_generation: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        draft_files: Option<Vec<DraftFile>>,
    },
    Pin {
        pinned: bool,
    },
    ClearSetup {
        target: SetupTarget,
    },
    SetSetup {
        target: SetupTarget,
        setup: SessionSetup,
    },
    RenameThread {
        title: String,
    },
    SelectModel {
        from: String,
        provider: String,
        model: Option<String>,
        handoff: bool,
    },
    SetNextModel {
        provider: String,
        session_id: String,
        selection: NextModel,
    },
    ChangeProvider {
        provider: String,
    },
    Handoff {
        from: String,
        provider: String,
    },
    Connect,
    Disconnect,
    Stop,
    // Sends text beside the shared draft, attachments and staged model.
    SendIndependent {
        expected_provider: String,
        text: String,
    },
    SetBrowserAccess {
        enabled: bool,
    },
    RemoveImage {
        id: String,
    },
    AppendBrowserFeedback {
        expected_provider: String,
        draft: String,
        draft_generation: u32,
        attachment_ids: Vec<String>,
        feedback: String,
        image: PromptImage,
    },
    AttachImages {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        expected_provider: Option<String>,
        images: Vec<PromptImage>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        insertion: Option<DraftInsertion>,
    },
    Submit {
        // A viewer can send immediately behind its draft save on the same socket.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        after_draft: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        draft_generation: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        expected_provider: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        expected_model: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        draft_files: Option<Vec<DraftFile>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        next_model: Option<NextModel>,
        // One-click starters must still target the same empty composer.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        starter_provider: Option<String>,
        // A pinned phrase is separate from the draft. Reject it if another
        // viewer has started typing, since submission clears the draft.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        empty_draft: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        suggested_draft_id: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        links: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachment_ids: Vec<String>,
    },
    ContinueTask {
        provider: String,
        task_id: String,
        message: String,
    },
    ResumeInterrupted {
        resume_id: String,
    },
    ScheduleQuotaResume {
        ticket: String,
    },
    CancelQuotaResume {
        ticket: String,
    },
    ResumeQuota {
        ticket: String,
    },
    DismissQuota {
        ticket: String,
    },
    RetryPrompt {
        ticket: String,
    },
    DismissPrompt {
        ticket: String,
    },
    Steer {
        turn_id: String,
        text: String,
    },
    ResumeQueue,
    EditQueued {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        revision: Option<String>,
        text: String,
        links: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        file_offsets: Option<Vec<u32>>,
    },
    MoveQueued {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        revision: Option<String>,
        order: Vec<String>,
        before_id: Option<String>,
    },
    RemoveQueued {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        revision: Option<String>,
    },
    SendAttachments {
        target_id: String,
        #[ts(optional)]
        target_title: Option<String>,
        #[ts(optional)]
        source_files: Option<Vec<DraftFile>>,
        target_provider: String,
        #[ts(optional, type = "number")]
        target_handoff_position: Option<i64>,
        attachment_ids: Vec<String>,
        // Null copies the files to the other draft. Text submits a separate prompt.
        text: Option<String>,
    },
    CloseListing {
        listing_id: String,
    },
    Respond {
        request_id: String,
        option_id: Option<String>,
    },
    Answer {
        request_id: String,
        action: String,
        content: Option<String>,
    },
    RewindThread {
        cursor_id: String,
    },
    ListSessions {
        #[ts(optional)]
        listing_id: Option<String>,
        cursor: Option<String>,
    },
    CancelWork {
        owner: String,
        kind: String,
        id: String,
    },
    CancelChild {
        session_id: String,
    },
    DeleteSession {
        listing_id: String,
        session_id: String,
    },
    InspectSession {
        listing_id: String,
        session_id: String,
    },
    ArchiveSession {
        listing_id: String,
        session_id: String,
        archived: bool,
    },
    ManageProviders {
        provider: String,
        session_id: String,
        #[ts(optional)]
        revision: Option<String>,
        action: String,
        data: Option<String>,
    },
    SetOption {
        config_id: String,
        value: String,
    },
    ConfirmApproval {
        revision: String,
        value: String,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum Timing {
    Once {
        #[ts(type = "number")]
        at: u64,
    },
    Interval {
        minutes: u32,
    },
    Weekly {
        time: String,
        days: Vec<u8>,
        zone: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ScheduleSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model: Option<String>,
    pub name: String,
    pub root: String,
    pub provider: String,
    pub prompt: String,
    pub timing: Timing,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ScheduleCreator {
    pub thread_id: String,
    pub provider: String,
    pub pending: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ScheduledTask {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub created_by: Option<ScheduleCreator>,
    pub id: String,
    pub revision: String,
    // The last configuration revision, retained across runs for in-progress edits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edit_revision: Option<String>,
    pub spec: ScheduleSpec,
    pub enabled: bool,
    #[ts(type = "number | null")]
    pub next_run_at: Option<u64>,
    #[ts(type = "number | null")]
    pub last_run_at: Option<u64>,
    pub last_thread_id: Option<String>,
}

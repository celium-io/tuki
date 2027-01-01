use super::*;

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

/// An omitted override preserves the saved value. Explicit null clears it.
pub fn project_override<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(d).map(Some)
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum WorktreeHook {
    Setup,
    Cleanup,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum JobResource {
    Light,
    Heavy,
    Performance,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum JobWait {
    Job(String),
    EarlierJobs,
    Slots,
    Cpu,
    Memory,
    Capacity,
}

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ManagedJob {
    pub id: String,
    pub label: String,
    pub resource: JobResource,
    pub thread_id: Option<String>,
    pub workflow_id: Option<String>,
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub waiting: Option<JobWait>,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct ProjectAction {
    pub id: String,
    pub label: String,
    pub command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub resource: Option<JobResource>,
    pub hook: Option<WorktreeHook>,
    pub preview: Option<String>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ProjectActions {
    pub revision: String,
    pub shared: Vec<ProjectAction>,
    pub local: Vec<ProjectAction>,
    /// Reviewed for this server run and the exact files on disk.
    pub trusted: Vec<String>,
    /// Workflows may run these after a restart or a commit, until the
    /// approved definition, branch or checkout changes.
    pub unattended: Vec<String>,
    /// Approved earlier with another command, branch or checkout. The action can
    /// be missing from both lists. Workflows cannot run these until someone
    /// reviews them or that state returns.
    #[serde(rename = "unattendedChanged")]
    pub unattended_changed: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub conflict: Option<String>,
    /// Why tuki.json supplies no actions. Local actions remain available.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub problem: Option<String>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[ts(export, export_to = "protocol.ts")]
pub enum ProjectActionCommand {
    Inspect,
    Save {
        revision: String,
        action: ProjectAction,
    },
    Delete {
        revision: String,
        id: String,
    },
    Trust {
        revision: String,
        id: String,
        trusted: bool,
    },
    Unattended {
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        setup: Option<bool>,
        revision: String,
        id: String,
        allowed: bool,
    },
    Run {
        revision: String,
        id: String,
        terminal_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        verification: Option<VerificationTarget>,
    },
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct TrackedRepository {
    pub id: String,
    pub path: String,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct RepositoryTarget {
    pub thread_id: String,
    pub id: String,
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum VerificationScope {
    Focused,
    Full,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct VerificationTarget {
    pub link_revision: String,
    pub scope: VerificationScope,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum CheckoutState {
    Clean,
    Modified,
    Unknown,
    Changed,
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum VerificationExit {
    Passed,
    Failed,
    Interrupted,
    Unconfirmed,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct LocalCheck {
    pub id: String,
    pub link_revision: String,
    pub repo: String,
    pub action_id: String,
    pub scope: VerificationScope,
    pub commit: Option<String>,
    pub checkout: CheckoutState,
    pub exit: VerificationExit,
    #[ts(type = "number")]
    pub started_at: u64,
}

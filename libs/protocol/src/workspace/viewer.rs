//! The first /client message and subsequent workspace snapshots and updates.
use super::{HostsPatch, ProjectFolder, ScheduledTask, Workflow};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// Only failures that a viewer can act on need a stable code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkspaceErrorCode {
    HomeLayoutChanged,
    WhiteboardChanged,
    DraftChanged,
    PlanChanged,
    PlanReviewExpired,
    DiffReviewExpired,
    CommentDraftLimit,
    ModelPending,
    ModelChanged,
    NextModelChanged,
    ModelRequired,
    LinkedHostsDisabled,
}

impl std::fmt::Display for WorkspaceErrorCode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::HomeLayoutChanged => {
                "Home changed elsewhere. Review your edits, then choose Cancel and reopen Customize Home to edit the saved layout."
            }
            Self::WhiteboardChanged => "Whiteboard changed. Read it again before editing.",
            Self::DraftChanged => "The draft changed. Check the shared text before editing again.",
            Self::PlanChanged => "The plan changed. Review the original steps again.",
            Self::DiffReviewExpired => {
                "Diff review expired. Check your draft and add any missing comments again."
            }
            Self::PlanReviewExpired => {
                "Plan review expired. Check your draft and add any missing comments again."
            }
            Self::CommentDraftLimit => "Add a comment and keep the complete draft within 32 KB.",
            Self::ModelPending => "Wait for model availability before sending.",
            Self::ModelChanged => "The model changed. Review it before sending.",
            Self::NextModelChanged => "The next model changed. Review it before sending.",
            Self::ModelRequired => "Choose a model before sending.",
            Self::LinkedHostsDisabled => {
                "Linked hosts are off. Start both servers with TUKI_LINKED_HOSTS=1."
            }
        })
    }
}
impl std::error::Error for WorkspaceErrorCode {}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkspaceFailure {
    #[ts(type = "unknown")]
    pub id: Value,
    pub error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub code: Option<WorkspaceErrorCode>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts", optional_fields = nullable)]
pub struct ViewerSelection {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<HostTarget>,
    pub selected: Option<String>,
    pub watching: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub also_watching: Option<String>,
    pub last_saved: Option<String>,
}

/// Pin the requested connection to the link the viewer actually saw.
#[derive(Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct HostTarget {
    pub id: String,
    pub revision: String,
    // Public device ID from the signed-in viewer's first snapshot, when paired.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pairing: Option<String>,
}

/// One-use enrollment by HTTP for browsers or by WebSocket for native phones.
#[derive(Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct PhonePairing {
    pub version: u32,
    pub pair: String,
    pub name: String,
}

/// First snapshot only. A browser can change its device cookie in another tab.
#[derive(Clone, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct RemoteAccess {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub expires: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub host: Option<String>,
    pub id: String,
    pub workspace: bool,
    pub terminal: bool,
}

/// A viewer presents credentials. Only the host decides what they authorize.
#[derive(Serialize, Deserialize, TS)]
#[serde(untagged, deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum ViewerHandshake {
    Local {
        token: String,
        #[serde(flatten)]
        #[ts(flatten)]
        selection: ViewerSelection,
    },
    Device {
        version: u32,
        device: String,
        #[serde(flatten)]
        #[ts(flatten)]
        selection: ViewerSelection,
    },
    Browser {
        version: u32,
        #[ts(type = "true")]
        cookie: bool,
        #[serde(flatten)]
        #[ts(flatten)]
        selection: ViewerSelection,
    },
    Pair(PhonePairing),
}

/// Changed indices are relative to the new window. Local viewers omit start.
#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct EntryPatch<Row> {
    // This viewer is reading a bounded window around an older search result.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub later: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start: Option<usize>,
    pub length: usize,
    pub changed: Vec<(usize, Row)>,
}

/// Read-only projection of a parent link and its child receipt. No grants or reply IDs.
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts", optional_fields)]
pub struct DelegatedTaskSummary {
    pub task_id: String,
    pub child_id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    pub status: DelegatedTaskStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum DelegatedTaskStatus {
    Starting,
    Running,
    Waiting,
    Stopping,
    Completed,
    Failed,
    Cancelled,
    Interrupted,
    Unavailable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkStatus {
    Pending,
    Running,
    Waiting,
    Completed,
    Cancelled,
    Review,
    Interrupted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum TaskSource {
    Manual,
    Agent,
    Plan,
    Delegation,
    Turn,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkOwner {
    pub title: String,
    pub provider: String,
    #[ts(optional, type = "number")]
    pub handoff_position: Option<i64>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(
    rename_all = "camelCase",
    tag = "action",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkEdit {
    Create { title: String },
    Rename { task_id: String, title: String },
    Delete { task_id: String },
    Update { task_id: String, status: WorkStatus },
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ResourceReading {
    pub cpu: Option<f32>,
    #[ts(type = "number")]
    pub memory: u64,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct HostResources {
    pub host: ResourceReading,
    #[ts(type = "number")]
    pub total_memory: u64,
    pub gpu: Option<u32>,
    pub threads: std::collections::BTreeMap<String, ResourceReading>,
}

/// Stable identities belong to individual runs or work items, never list offsets.
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ProjectTask {
    pub task_id: String,
    pub child_id: String,
    pub parent_id: String,
    pub title: String,
    #[ts(type = "number")]
    pub time: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub created: Option<u64>,
    pub status: DelegatedTaskStatus,
    pub blockers: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<TaskSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stage: Option<WorkStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub finished: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub waited_ms: Option<u64>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ArchivedBlocker {
    pub title: String,
    pub status: DelegatedTaskStatus,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct TaskGraph {
    pub revision: String,
    pub tasks: Vec<ProjectTask>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub archived_blockers: Option<std::collections::BTreeMap<String, ArchivedBlocker>>,
}

/// A live execution is distinct from its transcript position. An agent may
/// assign new work to the same child session.
#[derive(Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct LiveJob {
    pub run: String,
    #[ts(type = "number")]
    pub position: i64,
    #[ts(type = "number")]
    pub started_at: u64,
    pub title: String,
    pub kind: LiveKind,
    pub output: String,
    pub truncated: bool,
    pub background: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub background_index: Option<u32>,
    pub cancellable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum LiveKind {
    Terminal,
    Tool,
    Subagent,
    Hosted,
}

/// A missing section retains the viewer's previous value.
#[derive(Default, Serialize, TS)]
#[ts(export, export_to = "protocol.ts", optional_fields)]
pub struct ChatPatch<Row> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity: Option<Vec<LiveJob>>,
    pub selected: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown")]
    pub chat: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown")]
    pub outbox: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entries: Option<EntryPatch<Row>>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct EditResult {
    pub files: u32,
    pub incomplete: bool,
    pub partial: bool,
}

#[derive(Default, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts", optional_fields)]
pub struct WorkspacePatch<Row> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alerts: Option<Vec<super::ThreadAlert>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub managed_projects: Option<String>,
    #[serde(flatten)]
    #[ts(flatten)]
    pub main: ChatPatch<Row>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_access: Option<RemoteAccess>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hosts: Option<HostsPatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub side: Option<ChatPatch<Row>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub other_side: Option<ChatPatch<Row>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub projects: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_folders: Option<Vec<ProjectFolder>>,
    // Visible folders that could not be opened. Never persisted in project metadata.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable_folders: Option<Vec<String>>,
    // Visible checkout roots still in use even when automation details are unavailable.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub automated_worktrees: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resource_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_revisions: Option<std::collections::HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub apps_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub builder_preview: Option<super::AppBuilderPreview>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jobs: Option<Vec<super::ManagedJob>>,
    // Host-only invalidation. The graph itself is read on demand.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_graph_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflows: Option<Vec<Workflow>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedules: Option<Vec<ScheduledTask>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_boards: Option<Vec<super::PendingBoard>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub builtin_providers: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supports_visibility: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown")]
    pub model_previews: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown")]
    pub preferences: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown")]
    pub agents: Option<Value>,
    // A hidden project keeps its threads. Viewers retain local edits for these IDs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_thread_ids: Option<Vec<String>>,
    // A null summary removes the thread from the visible set.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "Record<string, unknown>")]
    pub threads: Option<std::collections::BTreeMap<String, Option<Value>>>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkspaceUpdate<Row> {
    pub view: WorkspacePatch<Row>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn workspace_failures_keep_the_message_and_omit_absent_codes() {
        use WorkspaceErrorCode::*;
        for (code, wire) in [
            (HomeLayoutChanged, "homeLayoutChanged"),
            (WhiteboardChanged, "whiteboardChanged"),
            (DraftChanged, "draftChanged"),
            (PlanChanged, "planChanged"),
            (PlanReviewExpired, "planReviewExpired"),
            (DiffReviewExpired, "diffReviewExpired"),
            (CommentDraftLimit, "commentDraftLimit"),
            (ModelPending, "modelPending"),
            (ModelChanged, "modelChanged"),
            (NextModelChanged, "nextModelChanged"),
            (ModelRequired, "modelRequired"),
            (LinkedHostsDisabled, "linkedHostsDisabled"),
        ] {
            let failure = WorkspaceFailure {
                id: json!(7),
                error: "Updated wording".into(),
                code: Some(code),
            };
            assert_eq!(
                json!(failure),
                json!({"id":7, "error":"Updated wording", "code":wire})
            );
        }
        let ordinary = WorkspaceFailure {
            id: json!(8),
            error: "Try again".into(),
            code: None,
        };
        assert_eq!(json!(ordinary), json!({"id":8, "error":"Try again"}));
    }

    #[test]
    fn credentials_are_exclusive_and_selection_preserves_nulls() {
        let local = json!({"token":"example","selected":null,"watching":"side","lastSaved":"main"});
        let auth: ViewerHandshake = serde_json::from_value(local.clone()).unwrap();
        assert_eq!(serde_json::to_value(auth).unwrap(), local);
        let dual = json!({"token":"example","selected":"main","watching":"side","alsoWatching":"second","lastSaved":null});
        let auth: ViewerHandshake = serde_json::from_value(dual.clone()).unwrap();
        assert_eq!(serde_json::to_value(auth).unwrap(), dual);
        for input in [
            json!({"version":1,"cookie":true}),
            json!({"version":1,"device":"example","selected":null}),
            json!({"version":1,"pair":"example","name":"Phone"}),
        ] {
            assert!(serde_json::from_value::<ViewerHandshake>(input).is_ok());
        }
        for input in [
            json!({"version":1,"cookie":true,"device":"example"}),
            json!({"version":1,"cookie":true,"remoteAccess":{"workspace":true}}),
            json!({"version":1,"pair":"example","name":"Browser","terminal":true}),
            json!({"version":1,"cookie":true,"token":null}),
            json!({"version":1,"pair":"example","name":"Phone","selected":"other"}),
            json!({"version":1,"device":"example","pair":"example"}),
        ] {
            assert!(serde_json::from_value::<ViewerHandshake>(input).is_err());
        }
    }

    #[test]
    fn a_patch_distinguishes_changes_clears_and_omitted_sections() {
        assert_eq!(
            json!(WorkspacePatch::<Value>::default()),
            json!({"selected":""})
        );
        let update = WorkspaceUpdate {
            view: WorkspacePatch {
                main: ChatPatch {
                    selected: "main".into(),
                    entries: Some(EntryPatch {
                        later: None,
                        start: Some(100),
                        length: 2,
                        changed: vec![(1, json!({"position":101}))],
                    }),
                    ..Default::default()
                },
                side: Some(ChatPatch {
                    selected: "other".into(),
                    ..Default::default()
                }),
                other_side: Some(ChatPatch {
                    selected: "second".into(),
                    ..Default::default()
                }),
                threads: Some([("gone".into(), None)].into()),
                workflows: Some(vec![]),
                ..Default::default()
            },
        };
        assert_eq!(
            json!(update),
            json!({"view":{
                "selected":"main",
                "entries":{"start":100,"length":2,"changed":[[1,{"position":101}]]},
                "side":{"selected":"other"},
                "otherSide":{"selected":"second"},
                "threads":{"gone":null},
                "workflows":[]
            }})
        );
    }
}

//! Viewer-authored data only. No executable code, credentials, project paths or grants in templates.
use super::Timing;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkflowDefinition {
    pub name: String,
    pub trigger: WorkflowTrigger,
    pub steps: Vec<WorkflowStep>,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkflowTrigger {
    Manual {},
    Schedule { timing: Timing },
    Webhook {},
    Github { repo: String, event: WorkflowEvent },
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkflowEvent {
    IssueOpened,
    PullRequestOpened,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkflowStep {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub when: Option<WorkflowCondition>,
    pub run: WorkflowAction,
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkflowCondition {
    Success,
    Failure,
    Always,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkflowAction {
    Agents {
        agents: Vec<WorkflowAgent>,
    },
    Approval {
        question: String,
    },
    ProjectAction {
        #[serde(rename = "actionId")]
        action_id: String,
    },
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkflowAgent {
    pub provider: String,
    pub prompt: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inputs: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkflowTarget {
    pub root: String,
    pub id: String,
    pub revision: String,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct Workflow {
    pub root: String,
    pub id: String,
    pub revision: String,
    pub definition: WorkflowDefinition,
    pub enabled: bool,
    #[ts(type = "number | null")]
    pub next_run_at: Option<u64>,
    /// Why Tuki turned the trigger off. Resuming or keeping it off clears this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub paused: Option<String>,
    /// Non-secret identifier of the active OS credential, scoped to this profile.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub signing_key_id: Option<String>,
    /// Accepted, signed event labels in arrival order. Never store request bodies or IDs.
    #[serde(default)]
    pub pending_deliveries: Vec<PendingDelivery>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub refused_deliveries: Option<u32>,
    pub runs: Vec<WorkflowRun>,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct PendingDelivery {
    pub source: String,
    #[ts(type = "number")]
    pub received_at: u64,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkflowRun {
    pub id: String,
    pub source: String,
    #[ts(type = "number")]
    pub started_at: u64,
    /// Set while the next agents wait for others to finish. It holds the time this
    /// run joined the line, which decides who goes first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub queued_at: Option<u64>,
    pub status: WorkflowStatus,
    pub steps: Vec<WorkflowCheckpoint>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkflowStatus {
    Running,
    Waiting,
    Succeeded,
    Failed,
    Skipped,
    Cancelled,
    Interrupted,
    Rejected,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkflowLabels {
    #[serde(rename = "actionId", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub action_id: Option<String>,
    pub providers: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkflowCheckpoint {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub labels: Option<WorkflowLabels>,
    pub id: String,
    pub status: WorkflowStatus,
    pub tasks: Vec<WorkflowTask>,
    #[serde(default, rename = "exitCode", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub exit_code: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub message: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkflowTask {
    pub thread_id: String,
    pub task_id: String,
    pub status: WorkflowStatus,
}

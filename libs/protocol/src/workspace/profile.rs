//! On-demand timing. Only the requesting viewer receives prompt previews and tool titles.
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ActivityKind {
    WaitingForModel,
    Thinking,
    Responding,
    Read,
    Edit,
    Delete,
    Move,
    Search,
    Execute,
    Fetch,
    Think,
    SwitchMode,
    Other,
    Approval,
    Question,
    Compacting,
    NoOutput,
    Stopping,
    ChildAgent,
    Background,
}

impl ActivityKind {
    pub fn is_tool(self) -> bool {
        use ActivityKind::*;
        matches!(
            self,
            Read | Edit | Delete | Move | Search | Execute | Fetch | Think | SwitchMode | Other
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ProfileStatus {
    Completed,
    Failed,
    Unfinished,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ProfileFlag {
    Interrupted,
    Stalled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileCategory {
    pub category: ActivityKind,
    pub ms: u64,
    pub count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tool_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileSpan {
    pub category: ActivityKind,
    pub offset_ms: u64,
    pub ms: u64,
    pub entry: Option<i64>,
    pub status: Option<ProfileStatus>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileTurn {
    pub id: String,
    pub started: u64,
    pub duration_ms: u64,
    pub queued_ms: u64,
    pub between_ms: u64,
    pub entry: i64,
    pub prompt: Option<String>,
    pub rewound: bool,
    pub active: bool,
    pub flags: Vec<ProfileFlag>,
    pub categories: Vec<ProfileCategory>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub spans: Option<Vec<ProfileSpan>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileTotals {
    pub worked_ms: u64,
    pub waited_ms: u64,
    pub between_ms: u64,
    pub categories: Vec<ProfileCategory>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThreadProfile {
    pub thread_id: String,
    pub revision: u64,
    pub totals: ProfileTotals,
    pub turns: Vec<ProfileTurn>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "Record<string, string>")]
    pub tool_titles: Option<std::collections::BTreeMap<i64, String>>,
    pub more: bool,
}

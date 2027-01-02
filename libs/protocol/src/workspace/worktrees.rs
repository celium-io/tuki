use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum WorktreeMode {
    Child,
    Continue,
    MoveDraft,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct WorktreeBase {
    pub name: String,
    pub commit: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct WorktreeTarget {
    pub path: String,
    pub branch: Option<String>,
    pub head: String,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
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
pub struct WorktreeList {
    pub bases: Vec<WorktreeBase>,
    pub checkouts: Vec<WorktreeInfo>,
    pub can_move_draft: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct WorktreeProposal {
    pub branch: Option<String>,
    pub base: Option<String>,
}

/// A first-send preparation never dispatches a prompt.
#[derive(Debug, Serialize, TS)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum DraftCheckout {
    Review {
        revision: String,
        branch: String,
        commit: String,
        files: Vec<String>,
    },
    Ready {
        branch: String,
    },
}

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum RepositoryAction {
    Initialize,
    Inspect,
    ConflictPreview {
        path: String,
    },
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
        review: String,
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
pub struct ConflictPreview {
    pub path: String,
    pub review: String,
    pub binary: bool,
    pub working: Option<String>,
    pub current: Option<String>,
    pub incoming: Option<String>,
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

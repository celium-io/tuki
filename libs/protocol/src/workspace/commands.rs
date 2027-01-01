//! Payloads shared by local and paired workspace viewers.
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct ReviewSourceLine {
    pub file: String,
    pub side: ReviewSide,
    pub line: u32,
    pub text: String,
    pub revision: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum ReviewSide {
    Added,
    Removed,
    Context,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct ReviewFinding {
    pub file: String,
    pub revision: String,
    pub side: ReviewSide,
    pub line: u32,
    pub severity: ReviewSeverity,
    pub finding: String,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum ReviewSeverity {
    High,
    Medium,
    Low,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum CheckpointAction {
    List,
    Preview {
        id: String,
    },
    Restore {
        id: String,
        preview: String,
    },
    Turn {
        id: String,
    },
    Compare {
        id: String,
        path: String,
    },
    ReviewFiles {
        id: String,
        paths: Vec<String>,
        undo: bool,
    },
    Recovery,
    NextFiles {
        id: String,
        preview: String,
    },
    ApplyFiles {
        id: String,
        preview: String,
    },
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct TurnSummary {
    pub id: String,
    pub files: u32,
    pub incomplete: bool,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct TurnFile {
    pub path: String,
    pub created: bool,
    pub deleted: bool,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct TurnFiles {
    pub changes: Vec<TurnFile>,
    pub undo: Vec<String>,
    pub interrupted: bool,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
#[serde(rename_all = "camelCase")]
pub struct TurnComparison {
    pub path: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub line_endings: Option<String>,
    pub binary: bool,
    pub before_size: Option<u32>,
    pub after_size: Option<u32>,
    pub before_mode: Option<u32>,
    pub after_mode: Option<u32>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct RestoreReview {
    pub preview: String,
    pub files: Vec<TurnComparison>,
    pub remaining: u32,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct CodeCheckpoint {
    pub id: String,
    pub path: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct CheckpointPreview {
    pub preview: String,
    pub current: String,
    pub restored: String,
    #[serde(rename = "lineEndings", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line_endings: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum FileRevision {
    Working,
    Staged,
    Untracked,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkspaceQuery {
    Locate {
        path: String,
    },
    Part {
        path: String,
        offset: u32,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<String>,
    },
    Archive {
        path: String,
    },
    Paths {
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        search: Option<String>,
    },
    Files {
        path: String,
    },
    Changes {
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        staging: Option<bool>,
    },
    DiffVersion {
        path: String,
        revision: FileRevision,
    },
    Document {
        path: String,
        // A link can point to a directory. File-only reads still reject one.
        #[ts(optional)]
        #[serde(
            default,
            rename = "allowFolder",
            skip_serializing_if = "Option::is_none"
        )]
        allow_folder: Option<bool>,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        revision: Option<FileRevision>,
    },
}

impl WorkspaceQuery {
    pub fn is_diff(&self) -> bool {
        matches!(
            self,
            Self::Changes { .. }
                | Self::DiffVersion {
                    revision: FileRevision::Working | FileRevision::Staged,
                    ..
                }
                | Self::Document {
                    revision: Some(FileRevision::Working | FileRevision::Staged),
                    ..
                }
        )
    }
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum GitAction {
    Stage {
        path: String,
        version: String,
    },
    Unstage {
        path: String,
    },
    Commit {
        message: String,
        snapshot: String,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        job: Option<String>,
    },
    StageAll {
        paths: Vec<String>,
        versions: Vec<String>,
    },
    UnstageAll {
        paths: Vec<String>,
    },
    ReviewDiscard {
        path: String,
    },
    Discard {
        path: String,
        version: String,
    },
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum FileAction {
    CreateFolder {
        path: String,
    },
    Create {
        path: String,
    },
    Review {
        path: String,
    },
    Rename {
        path: String,
        to: String,
        version: String,
    },
    Delete {
        path: String,
        version: String,
    },
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum TerminalCommand {
    Resume {
        id: String,
        key: String,
        cols: u16,
        rows: u16,
    },
    Open {
        id: String,
        root: String,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        login: Option<String>,
        cols: u16,
        rows: u16,
    },
    Resize {
        id: String,
        cols: u16,
        rows: u16,
    },
    Write {
        id: String,
        data: String,
    },
    Close {
        id: String,
    },
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct FileEntry {
    pub name: String,
    pub directory: bool,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct FileChange {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub path: String,
    pub status: String,
    pub revision: FileRevision,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct WorkspaceChanges {
    pub branch: String,
    pub changes: Vec<FileChange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub snapshot: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub blocked: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct FileComparison {
    pub format: String,
    pub before: Option<String>,
    pub after: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum WorkspacePage {
    Location {
        path: String,
        absolute: String,
        directory: bool,
    },
    Part {
        path: String,
        offset: u32,
        size: u32,
        version: String,
        data: String,
    },
    Archive {
        path: String,
        version: String,
        entries: Vec<(String, u32)>,
        sections: Vec<(String, Vec<Vec<String>>)>,
    },
    Paths {
        paths: Vec<String>,
        truncated: bool,
    },
    Files {
        path: String,
        entries: Vec<FileEntry>,
    },
    Changes(WorkspaceChanges),
    DiffVersion {
        path: String,
        version: String,
    },
    Document {
        path: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        version: Option<String>,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        warning: Option<String>,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        comparison: Option<FileComparison>,
        #[ts(optional, rename = "stageVersion")]
        #[serde(rename = "stageVersion", skip_serializing_if = "Option::is_none")]
        stage_version: Option<String>,
    },
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(untagged, deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum TerminalEvent {
    Queued {
        queued: bool,
        #[serde(rename = "jobId", skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        job_id: Option<String>,
    },
    Data {
        data: String,
        #[serde(rename = "previewError", skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        preview_error: Option<bool>,
    },
    Preview {
        preview: String,
    },
    Exit {
        #[serde(rename = "exitCode")]
        #[ts(type = "number")]
        exit_code: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        error: Option<String>,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, to_value};

    #[test]
    fn workspace_replies_keep_the_existing_flat_wire_format() {
        for page in [
            json!({"type":"changes","branch":"main","changes":[{"path":"a","revision":"staged","status":"M"}]}),
            json!({"type":"document","path":"a","text":"hello"}),
            json!({"type":"paths","paths":["a"],"truncated":false}),
            json!({"type":"files","path":"","entries":[{"name":"a","directory":false}]}),
        ] {
            let parsed: WorkspacePage = serde_json::from_value(page.clone()).unwrap();
            assert_eq!(to_value(parsed).unwrap(), page);
        }
        for event in [
            json!({"data":"ok"}),
            json!({"queued":true}),
            json!({"queued":true,"jobId":"build"}),
            json!({"data":"Port in use.","previewError":true}),
            json!({"preview":"page"}),
            json!({"exitCode":0}),
        ] {
            let parsed: TerminalEvent = serde_json::from_value(event.clone()).unwrap();
            assert_eq!(to_value(parsed).unwrap(), event);
        }
        assert!(serde_json::from_value::<TerminalEvent>(json!({"data":"a","exitCode":0})).is_err());
    }
}

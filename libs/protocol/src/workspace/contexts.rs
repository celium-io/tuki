use serde::Serialize;
use ts_rs::TS;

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

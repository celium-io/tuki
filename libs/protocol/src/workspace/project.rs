use super::*;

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

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct ProjectAction {
    pub id: String,
    pub label: String,
    pub command: String,
    pub hook: Option<WorktreeHook>,
    pub preview: Option<String>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ProjectActions {
    pub revision: String,
    pub shared: Vec<ProjectAction>,
    pub local: Vec<ProjectAction>,
    pub trusted: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub conflict: Option<String>,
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
    Run {
        revision: String,
        id: String,
        terminal_id: String,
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

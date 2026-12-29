//! Portable records shared by the workspace validator and database importer.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tuki_protocol::{ProfileTurn, ProjectFolder, ScheduledTask};

// Only ancestry and usage ownership need to survive across conversation records.
pub(crate) type Family = std::collections::HashMap<String, (Option<String>, String, bool)>;

/// Each app owns its published versions, draft checkpoints and records. Links are
/// derived from validated record fields and never supplied by an archive.
#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum AppEntry {
    App {
        id: String,
        name: String,
        created: i64,
        revision: i64,
        published: Option<i64>,
        draft: Option<Value>,
        records: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        checkpoints: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exchanges: Option<i64>,
    },
    Exchange {
        app: String,
        exchange: tuki_protocol::AppExchange,
    },
    Checkpoint {
        app: String,
        revision: i64,
        definition: Value,
    },
    Version {
        app: String,
        version: i64,
        created: i64,
        definition: Value,
    },
    Record {
        app: String,
        collection: String,
        id: String,
        revision: i64,
        trashed: bool,
        data: Value,
    },
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Backup {
    pub created: u64,
    pub projects: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<ProjectFolder>,
    pub preferences: Value,
    pub conversations: Vec<Conversation>,
    pub schedules: Vec<ScheduledTask>,
    pub usage: Vec<Value>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Conversation {
    pub thread: Value,
    pub entries: Vec<Value>,
    pub outbox: Value,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub profile: Vec<ProfileTurn>,
}

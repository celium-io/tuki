//! User-owned settings are separate from an app definition and its records.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub use tuki_protocol::{AppPolicy as Policy, AppRule as Rule, AppWriteSettings as Settings};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Apply,
    Review,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Proposal {
    pub view: String,
    pub decision: Decision,
    pub action: Change,
}

// The assistant cannot restore or permanently delete a record.
#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Create {
        fields: Map<String, Value>,
    },
    Edit {
        id: String,
        revision: i64,
        set: Map<String, Value>,
        clear: Vec<String>,
    },
    Toggle {
        id: String,
        revision: i64,
        field: String,
        value: bool,
    },
    Delete {
        id: String,
        revision: i64,
    },
}

pub(crate) fn rule(policy: Policy, action: &Change) -> Rule {
    match policy {
        Policy::ReadOnly {} => Rule::Deny,
        Policy::AskFirst {} => Rule::Ask,
        Policy::AgentDecides {} => Rule::AgentDecides,
        Policy::FullAuto {} => Rule::Automatic,
        Policy::Custom {
            create,
            edit,
            toggle,
            delete,
        } => match action {
            Change::Create { .. } => create,
            Change::Edit { .. } => edit,
            Change::Toggle { .. } => toggle,
            Change::Delete { .. } => delete,
        },
    }
}

#[derive(Clone)]
pub struct Batch {
    pub(crate) exchange: Option<Box<tuki_protocol::AppExchange>>,
    pub(crate) selection: Option<(String, Vec<tuki_protocol::AppRowKey>)>,
    pub(crate) app: String,
    pub(crate) published: i64,
    pub(crate) settings: Settings,
    pub(crate) changes: Vec<Proposal>,
}

#[derive(Clone)]
pub(crate) enum Plan {
    Records(Batch),
    NewDraft(crate::app_definition::Definition),
    EditDraft {
        app: String,
        revision: i64,
        definition: crate::app_definition::Definition,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Applied {
    Records(Vec<super::ProjectedRow>),
    Draft {
        #[serde(flatten)]
        receipt: tuki_protocol::AppReceipt,
        sample: Value,
    },
}

#[derive(Serialize, PartialEq)]
#[serde(untagged)]
pub enum Preview {
    Records {
        app: String,
        published: i64,
        changes: Vec<tuki_protocol::AppReviewChange>,
    },
    Draft(Value),
}

pub struct Submission {
    pub(crate) plan: Plan,
    pub(crate) reviewed: Option<Preview>,
    pub(crate) shutdown: tokio::sync::watch::Receiver<bool>,
    pub(crate) live: std::sync::Weak<()>,
    pub(crate) deadline: std::time::Instant,
}

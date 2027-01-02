use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum Timing {
    Once {
        #[ts(type = "number")]
        at: u64,
    },
    Interval {
        minutes: u32,
    },
    Weekly {
        time: String,
        days: Vec<u8>,
        zone: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ScheduleSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model: Option<String>,
    pub name: String,
    pub root: String,
    pub provider: String,
    pub prompt: String,
    pub timing: Timing,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ScheduleCreator {
    pub thread_id: String,
    pub provider: String,
    pub pending: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ScheduledTask {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub created_by: Option<ScheduleCreator>,
    pub id: String,
    pub revision: String,
    // The last configuration revision, retained across runs for in-progress edits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edit_revision: Option<String>,
    pub spec: ScheduleSpec,
    pub enabled: bool,
    #[ts(type = "number | null")]
    pub next_run_at: Option<u64>,
    #[ts(type = "number | null")]
    pub last_run_at: Option<u64>,
    pub last_thread_id: Option<String>,
}

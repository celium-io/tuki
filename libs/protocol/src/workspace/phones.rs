use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "action", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum PhoneAction {
    List,
    Pair,
    PairWorkspace { terminal: bool },
    Revoke { id: String },
    Forget,
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum PushPlatform {
    Ios,
    Android,
}

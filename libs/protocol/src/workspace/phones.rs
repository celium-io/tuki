use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "action", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum ClientOperation {
    List,
    Pair,
    PairWorkspace,
    Revoke { id: String },
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "action", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum PhoneAction {
    PairLocal,
    Linked {
        host: String,
        revision: String,
        operation: ClientOperation,
    },
    List,
    Pair,
    PairWorkspace {
        terminal: bool,
    },
    Revoke {
        id: String,
    },
    Forget,
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum PushPlatform {
    Ios,
    Android,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AlertKind {
    Approval,
    Question,
    Completed,
    Failure,
}

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ThreadAlert {
    pub id: String,
    pub thread_id: String,
    pub kind: AlertKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub last_position: Option<i64>,
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum NotificationPreview {
    Private,
    Project,
    Thread,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct NotificationOptions {
    pub approvals: bool,
    pub questions: bool,
    pub finished: bool,
    pub failures: bool,
    pub side_chats: bool,
    pub sound: bool,
    pub preview: NotificationPreview,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct WebSubscription {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum WebPushAction {
    Status,
    Subscribe {
        revision: Option<String>,
        subscription: WebSubscription,
        choices: NotificationOptions,
    },
    Disable {
        revision: String,
    },
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct WebPushState {
    pub public_key: String,
    pub revision: Option<String>,
    pub choices: Option<NotificationOptions>,
}

//! Whiteboards are requested separately. Neither lists nor transcript patches carry drawings.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum BoardAccess {
    Off,
    View,
    Edit,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum BoardState {
    Private,
    Owner,
    Pending,
    Unavailable,
    Shared,
}

/// Why a joined board cannot be opened. Never reveal whether the owner revoked
/// access, archived the thread or deleted it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum BoardLoss {
    Offline,
    Ended,
    /// This computer has no control link to the owner anymore.
    Unlinked,
    /// The two computers cannot exchange this board.
    Update,
}

/// A linked thread waiting for the owner's answer. Only the profile owner receives it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct PendingBoard {
    pub thread_id: String,
    pub id: String,
    pub host: String,
    pub title: String,
    #[ts(type = "number")]
    pub requested: u64,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct BoardRequest {
    pub id: String,
    pub host: String,
    pub thread: String,
    pub title: String,
    pub access: BoardAccess,
    // Requests saved by an earlier version have no time.
    #[serde(default)]
    #[ts(type = "number")]
    pub requested: u64,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts", optional_fields)]
pub struct BoardView {
    pub state: BoardState,
    pub revision: String,
    /// Changes only with the drawing. A permission change keeps it.
    #[serde(default)]
    pub drawing: String,
    pub access: BoardAccess,
    pub agent: BoardAccess,
    pub requests: Vec<BoardRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lost: Option<BoardLoss>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown[]")]
    pub elements: Option<Vec<Value>>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum BoardAction {
    Read {
        #[serde(default)]
        #[ts(optional)]
        known: Option<String>,
    },
    Publish {
        #[ts(type = "unknown[]")]
        elements: Vec<Value>,
    },
    Save {
        revision: String,
        #[ts(type = "unknown[]")]
        elements: Vec<Value>,
    },
    Join {
        host: String,
        revision: String,
        thread: String,
    },
    Grant {
        id: String,
        revision: String,
        access: BoardAccess,
    },
    Agent {
        revision: String,
        access: BoardAccess,
    },
    Leave {
        revision: String,
    },
    /// End access for every linked thread and this thread's agent. Keep the drawing.
    StopSharing,
}

/// Only these operations can travel to the owner. No onward routing or permission changes.
#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum BoardPeerAction {
    Leave,
    Request {
        title: String,
    },
    Read {
        known: String,
    },
    Save {
        revision: String,
        #[ts(type = "unknown[]")]
        elements: Vec<Value>,
    },
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct BoardPeer {
    pub owner: String,
    pub thread: String,
    pub id: String,
    pub action: BoardPeerAction,
}

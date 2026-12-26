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

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct BoardRequest {
    pub id: String,
    pub host: String,
    pub thread: String,
    pub title: String,
    pub access: BoardAccess,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts", optional_fields)]
pub struct BoardView {
    pub state: BoardState,
    pub revision: String,
    pub access: BoardAccess,
    pub agent: BoardAccess,
    pub requests: Vec<BoardRequest>,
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

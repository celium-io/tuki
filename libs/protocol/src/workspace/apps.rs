//! Personal apps are read on demand, separately from conversation snapshots.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppField {
    pub id: String,
    pub label: String,
    pub required: bool,
    pub kind: AppFieldKind,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppFieldKind {
    Text {},
    Integer {},
    Boolean {},
    Money { currency: String },
    Image {},
    References { collection: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AppLayout {
    Table,
    List,
    Gallery,
}

#[derive(Clone, Debug, Eq, Hash, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppAction {
    Create {},
    Edit {},
    Toggle { field: String },
    Delete {},
    Purge {},
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppView {
    pub id: String,
    pub collection: String,
    pub layout: AppLayout,
    pub fields: Vec<AppField>,
    pub actions: Vec<AppAction>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct AppSummary {
    pub id: String,
    pub name: String,
    #[ts(type = "number")]
    pub revision: i64,
    #[ts(type = "number | null")]
    pub published: Option<i64>,
    pub has_draft: bool,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppReceipt {
    pub id: String,
    #[ts(type = "number")]
    pub revision: i64,
    #[ts(type = "number | null")]
    pub published: Option<i64>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppPage {
    pub name: String,
    pub views: Vec<AppView>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppRowKey {
    pub id: String,
    #[ts(type = "number")]
    pub revision: i64,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(untagged)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppValue {
    Text(String),
    Number(#[ts(type = "number")] i64),
    Flag(bool),
    Links(Vec<String>),
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppRow {
    pub id: String,
    #[ts(type = "number")]
    pub revision: i64,
    pub fields: BTreeMap<String, AppValue>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppRows {
    pub items: Vec<AppRow>,
    pub next: Option<AppRowKey>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppTarget {
    pub app: String,
    #[ts(type = "number")]
    pub published: i64,
    pub view: String,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppCommand {
    List {
        after: Option<String>,
    },
    CreateDraft {
        name: String,
        fields: Vec<AppField>,
        layout: AppLayout,
    },
    Open {
        app: String,
        #[ts(type = "number")]
        revision: i64,
        draft: bool,
    },
    Publish {
        app: String,
        #[ts(type = "number")]
        revision: i64,
    },
    Records {
        target: AppTarget,
        change: AppRecords,
    },
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppRecords {
    List {
        trash: bool,
        after: Option<AppRowKey>,
    },
    Create {
        fields: BTreeMap<String, AppValue>,
    },
    Edit {
        row: AppRowKey,
        set: BTreeMap<String, AppValue>,
        clear: Vec<String>,
    },
    SetFlag {
        row: AppRowKey,
        field: String,
        value: bool,
    },
    Delete {
        row: AppRowKey,
    },
    Restore {
        row: AppRowKey,
    },
}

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

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AppImageSize {
    Small,
    Medium,
    Large,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AppSpacing {
    Compact,
    Normal,
    Relaxed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AppAlignment {
    Start,
    Center,
    End,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppSection {
    // Index of the first field in this group, in display order.
    pub start: u8,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppAppearance {
    pub image_size: AppImageSize,
    pub spacing: AppSpacing,
    pub alignment: AppAlignment,
    pub corner: Option<String>,
    pub sections: Vec<AppSection>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AppScreen {
    Desktop,
    Tablet,
    Phone,
}

/// Only presentation can vary with the space available to the view.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppLayoutOverride {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub layout: Option<AppLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub image_size: Option<AppImageSize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub spacing: Option<AppSpacing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub alignment: Option<AppAlignment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub order: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hidden: Option<Vec<String>>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub appearance: Option<AppAppearance>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub desktop: Option<AppLayoutOverride>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tablet: Option<AppLayoutOverride>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub phone: Option<AppLayoutOverride>,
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
    pub draft_name: Option<String>,
    pub field_labels: Vec<String>,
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

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppRowKey {
    pub id: String,
    #[ts(type = "number")]
    pub revision: i64,
}

#[derive(Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppValue {
    Text(String),
    Number(#[ts(type = "number")] i64),
    Flag(bool),
    Links(Vec<String>),
}

#[derive(Clone, PartialEq, Serialize, Deserialize, TS)]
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

#[derive(Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppTarget {
    pub app: String,
    #[ts(type = "number")]
    pub published: i64,
    pub view: String,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AppRefresh {
    Manual,
    Hourly,
    Daily,
}

#[derive(Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppSource {
    pub url: Option<String>,
    pub key: String,
    pub columns: BTreeMap<String, String>,
    pub refresh: AppRefresh,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppSourceAction {
    Read {},
    Preview {
        revision: String,
        source: AppSource,
        document: Option<String>,
    },
    Apply {
        ticket: String,
    },
    Pause {
        revision: String,
    },
    Disconnect {
        revision: String,
    },
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppSourceState {
    pub revision: String,
    pub source: Option<AppSource>,
    #[ts(type = "number | null")]
    pub next: Option<i64>,
    #[ts(type = "number | null")]
    pub checked: Option<i64>,
    pub status: String,
}

#[derive(Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppImportRow {
    pub key: String,
    pub before: Option<AppRow>,
    pub fields: BTreeMap<String, AppValue>,
}

#[derive(Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppImport {
    pub changes: Vec<AppImportRow>,
    pub skipped: u32,
    pub unchanged: u32,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppSourcePage {
    pub state: AppSourceState,
    pub preview: Option<AppImport>,
    pub ticket: Option<String>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppCommand {
    Source {
        target: AppTarget,
        action: AppSourceAction,
    },
    Builder {
        action: AppBuilderAction,
    },
    Chat {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        conversation: Option<String>,
        target: AppTarget,
        action: AppChatAction,
    },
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

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, TS)]
#[ts(export, export_to = "protocol.ts")]
#[serde(rename_all = "camelCase")]
pub enum AppRule {
    Deny,
    Ask,
    AgentDecides,
    Automatic,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, TS)]
#[ts(export, export_to = "protocol.ts")]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum AppPolicy {
    ReadOnly {},
    AskFirst {},
    AgentDecides {},
    FullAuto {},
    Custom {
        create: AppRule,
        edit: AppRule,
        toggle: AppRule,
        delete: AppRule,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppWriteSettings {
    #[ts(type = "number")]
    pub revision: i64,
    pub policy: AppPolicy,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppChatAction {
    Read {
        before: Option<String>,
    },
    Configure {
        #[ts(type = "number")]
        revision: i64,
        policy: AppPolicy,
    },
    Send {
        agent: String,
        model: String,
        text: String,
        #[ts(type = "number")]
        revision: i64,
        selection: Vec<AppRowKey>,
        scope: AppScope,
    },
    Resolve {
        id: String,
        approve: bool,
    },
    Stop {
        id: String,
    },
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AppScope {
    Selected,
    WholeApp,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppExchange {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub conversation: Option<String>,
    pub id: String,
    pub question: String,
    pub answer: String,
    pub agent: String,
    pub model: String,
    pub scope: AppScope,
    pub selected: u32,
    pub result: AppChatResult,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppChatResult {
    Answer {},
    Saved { count: u32 },
    Declined {},
    Pending {},
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppConversation {
    pub id: Option<String>,
    pub title: String,
    pub agent: String,
    pub model: String,
    pub pending: bool,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppChat {
    pub conversations: Vec<AppConversation>,
    #[serde(rename = "failedQuestion")]
    pub failed_question: Option<String>,
    pub agents: BTreeMap<String, Vec<String>>,
    pub settings: AppWriteSettings,
    pub history: Vec<AppExchange>,
    pub older: bool,
    pub pending: Option<AppPending>,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AppPending {
    Working {
        id: String,
        question: String,
    },
    Review {
        id: String,
        exchange: AppExchange,
        changes: Vec<AppReviewChange>,
        #[ts(type = "number")]
        expires: i64,
    },
    Saving {},
}

#[derive(Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppReviewChange {
    pub view: String,
    pub before: Option<AppRow>,
    pub after: AppReviewRow,
}

#[derive(Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppReviewRow {
    pub fields: BTreeMap<String, AppValue>,
    #[serde(default)]
    pub trashed: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppDesign {
    pub format: u8,
    pub name: String,
    pub collections: Vec<AppCollection>,
    pub views: Vec<AppViewSpec>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppCollection {
    pub id: String,
    pub fields: Vec<AppField>,
}

impl AppCollection {
    pub fn field(&self, id: &str) -> Option<&AppField> {
        self.fields.iter().find(|f| f.id == id)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppViewSpec {
    pub id: String,
    pub collection: String,
    pub layout: AppLayout,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub appearance: Option<AppAppearance>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub desktop: Option<AppLayoutOverride>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tablet: Option<AppLayoutOverride>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub phone: Option<AppLayoutOverride>,
    pub fields: Vec<String>,
    pub actions: Vec<AppAction>,
}

impl AppViewSpec {
    pub fn screen(&self, screen: AppScreen) -> Option<&AppLayoutOverride> {
        match screen {
            AppScreen::Desktop => self.desktop.as_ref(),
            AppScreen::Tablet => self.tablet.as_ref(),
            AppScreen::Phone => self.phone.as_ref(),
        }
    }

    pub fn visible(&self, id: &str) -> bool {
        self.fields.iter().any(|field| field == id)
    }
}

#[derive(Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppRevision {
    pub app: String,
    #[ts(type = "number")]
    pub revision: i64,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppBuilderFocus {
    pub view: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub field: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<AppScreen>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum AppBuilderAction {
    Open {
        target: Option<AppRevision>,
    },
    Suggest {
        target: Option<AppRevision>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        definition: Option<AppDesign>,
        agent: String,
        model: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        focus: Option<AppBuilderFocus>,
        id: String,
        text: String,
        history: Vec<AppBuilderMessage>,
    },
    Stop {
        id: String,
    },
    Save {
        target: Option<AppRevision>,
        definition: AppDesign,
    },
    History {
        target: AppRevision,
        #[ts(type = "number | null")]
        before: Option<i64>,
    },
    Recover {
        target: AppRevision,
        #[ts(type = "number")]
        checkpoint: i64,
    },
    Discard {
        target: AppRevision,
    },
    Restore {
        target: AppRevision,
        #[ts(type = "number")]
        version: i64,
    },
    PreviewVersion {
        target: AppRevision,
        #[ts(type = "number")]
        version: i64,
    },
}

#[derive(Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppBuilderMessage {
    pub question: String,
    pub answer: String,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppEditor {
    pub current: Option<AppDesign>,
    pub draft: Option<AppDesign>,
    pub agents: BTreeMap<String, Vec<String>>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppSuggestion {
    pub answer: String,
    pub definition: Option<AppDesign>,
}

#[derive(Clone, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppBuilderPreview {
    pub id: String,
    pub definition: AppDesign,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppHistory {
    pub drafts: Vec<AppCheckpoint>,
    pub versions: Vec<AppVersion>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppCheckpoint {
    #[ts(type = "number")]
    pub revision: i64,
    pub name: String,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct AppVersion {
    #[ts(type = "number")]
    pub version: i64,
    #[ts(type = "number")]
    pub created: i64,
}

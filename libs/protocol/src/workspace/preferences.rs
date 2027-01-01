use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Who predicts the next prompt. A chosen model receives the end of the
/// conversation, even when another agent runs the thread.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum PromptSuggestions {
    Off,
    #[default]
    Agent,
    Model {
        provider: String,
        model: String,
    },
}

#[derive(Debug, Copy, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum AgentMessages {
    Off,
    OnRequest,
    Automatic,
}

/// Partial changes to shared defaults. Per-project overrides have their own
/// commands so an older viewer cannot replace another project's settings.
#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct PreferencePatch {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_workflows: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_scheduled_tasks: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_contexts: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_apps: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_thread_profiler: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_pinned_phrases: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lab_home: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub home_layout: Option<Vec<HomePlacement>>,
    // Required with home_layout. Compare the saved list before filling missing sections.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_home_layout: Option<Vec<HomePlacement>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_resume: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settle_idle_days: Option<u16>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settle_closed_pulls: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_links_externally: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_browser_access: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_workspace_tools: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_messages: Option<AgentMessages>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<u8>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub send_key: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub steer_while_busy: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_model: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_suggestions: Option<PromptSuggestions>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_suggestions: Option<PromptSuggestions>,
}

/// A part of Home. Viewers fill each one from the thread summaries they already have.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum HomeSection {
    Prompt,
    Attention,
    Running,
    Recent,
}

/// One section in the order shown. Viewers show sections missing from a saved
/// layout last, so an older layout never hides a newer section.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct HomePlacement {
    pub section: HomeSection,
    pub hidden: bool,
}

/// Named colors let each viewer keep icons readable in its own theme.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum IconColor {
    Default,
    Red,
    Orange,
    Yellow,
    Green,
    Teal,
    Blue,
    Purple,
    Pink,
}

/// The editable part of a pinned phrase. The slot is its number key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct PhraseContent {
    pub slot: u8,
    pub text: String,
    /// A Lucide icon name in kebab case.
    pub icon: String,
    pub color: IconColor,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct PinnedPhrase {
    pub id: String,
    pub revision: String,
    pub content: PhraseContent,
}

/// Preferences for a new main conversation. Agent option IDs are account-specific.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct ThreadDefaults {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<AgentDefault>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approvals: Option<AgentDefault>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkout: Option<CheckoutDefault>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch_prefix: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submodules: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_folder: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AgentDefault {
    pub provider: String,
    pub value: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum CheckoutDefault {
    Current,
    Worktree,
}

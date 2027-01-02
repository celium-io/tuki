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
#[serde_with::skip_serializing_none]
#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts", optional_fields)]
pub struct PreferencePatch {
    pub lab_workflows: Option<bool>,
    pub lab_scheduled_tasks: Option<bool>,
    pub lab_contexts: Option<bool>,
    pub lab_thread_profiler: Option<bool>,
    pub lab_pinned_phrases: Option<bool>,
    pub lab_home: Option<bool>,
    pub home_layout: Option<Vec<HomePlacement>>,
    // Required with home_layout. Compare the saved list before filling missing sections.
    pub expected_home_layout: Option<Vec<HomePlacement>>,
    pub auto_resume: Option<bool>,
    pub settle_idle_days: Option<u16>,
    pub settle_closed_pulls: Option<bool>,
    pub open_links_externally: Option<bool>,
    pub default_browser_access: Option<bool>,
    pub default_workspace_tools: Option<bool>,
    pub agent_messages: Option<AgentMessages>,
    pub theme: Option<String>,
    pub font_size: Option<u8>,
    pub send_key: Option<String>,
    pub steer_while_busy: Option<bool>,
    pub provider: Option<String>,
    pub default_model: Option<String>,
    pub prompt_suggestions: Option<PromptSuggestions>,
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
#[serde_with::skip_serializing_none]
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts", optional_fields)]
pub struct ThreadDefaults {
    pub effort: Option<AgentDefault>,
    pub approvals: Option<AgentDefault>,
    pub checkout: Option<CheckoutDefault>,
    pub branch_prefix: Option<String>,
    pub submodules: Option<bool>,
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

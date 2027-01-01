use super::{SessionSetup, SetupTarget, ThreadOrganization};
use crate::PromptImage;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct MessageMatch {
    pub thread_id: String,
    #[ts(type = "number")]
    pub position: i64,
    pub excerpt: String,
}

/// The exact message boundary reviewed in the current conversation.
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct MessageCheckpoint {
    pub cursor_id: String,
    pub message_id: String,
    #[ts(type = "number")]
    pub position: i64,
    pub revision: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct ForkWorktree {
    pub root: String,
    pub branch: String,
    pub base: super::WorktreeBase,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum SearchScope {
    Project,
    All,
    Archived,
}

#[derive(Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum SearchSource {
    Message {
        #[ts(type = "number")]
        position: i64,
    },
    Title,
    Branch,
    PullRequest,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct ThreadSearchHit {
    pub thread_id: String,
    pub source: SearchSource,
    pub excerpt: String,
}

#[derive(Default, Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct ThreadSearchPage {
    pub hits: Vec<ThreadSearchHit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next: Option<String>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct SuggestionLaunch {
    #[ts(type = "number")]
    pub position: i64,
    #[ts(type = "number")]
    pub time: u64,
    pub reply: String,
    pub line: u32,
    pub prompt: String,
    pub root: String,
    pub project_id: String,
    pub provider: String,
    pub revision: Option<String>,
    pub model: Option<String>,
    pub isolated: bool,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
}

/// UTF-16 offsets refer to the plain draft, without any display labels.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct DraftFile {
    pub id: String,
    pub at: u32,
}

/// A viewer chooses a fresh ID and the next revision of the destination.
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AttachmentShare {
    pub id: String,
    pub revision: u32,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct ReviewedDraft {
    pub draft: String,
    pub files: Vec<DraftFile>,
    pub attachment_ids: Vec<String>,
    pub provider: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum PlanCommentSource {
    Pending {
        id: String,
    },
    Current {
        #[ts(type = "number")]
        position: i64,
        version: String,
    },
    Reviewed,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct DiffComment {
    pub id: String,
    pub revision: u32,
    pub feedback: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(untagged, deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum DiffFeedback {
    // Git assistance and older viewers send one untracked string.
    Text(String),
    Review {
        #[ts(optional)]
        repository: Option<String>,
        comments: Vec<DiffComment>,
    },
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct PlanComment {
    pub id: String,
    pub revision: u32,
    pub source: PlanCommentSource,
    pub feedback: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct DraftInsertion {
    pub draft: String,
    pub at: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub before: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct Prompt {
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<PromptImage>,
    #[serde(
        default,
        rename = "fileOffsets",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub file_offsets: Option<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<String>,
    // Ordered ACP blocks with attachment bodies stored only in images.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown[]")]
    pub layout: Option<Vec<Value>>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct StashedPrompt {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum SteeringDecision {
    Discard,
    KeepPaused,
}

/// A choice for a future turn, independent of the active provider configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct NextModel {
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub effort: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct AnswerFile {
    pub field: String,
    pub image: PromptImage,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "protocol.ts")]
pub enum ThreadAction {
    UploadChunk {
        upload_id: String,
        name: String,
        size: u32,
        offset: u32,
        data: String,
        #[ts(optional)]
        request_id: Option<String>,
    },
    CancelUpload {
        upload_id: String,
    },
    DenyWithNote {
        request_id: String,
        note: String,
    },
    AnswerWithFiles {
        request_id: String,
        content: String,
        files: Vec<AnswerFile>,
    },
    SetOrganization {
        #[ts(optional)]
        undo_id: Option<String>,
        revision: String,
        #[ts(optional)]
        review: Option<String>,
        state: ThreadOrganization,
    },
    SelectThread,
    SelectMessage {
        #[ts(type = "number")]
        position: i64,
        excerpt: String,
        archived: bool,
    },
    SetUnread {
        unread: bool,
        #[ts(optional)]
        revision: Option<String>,
    },
    SetNeverSettle {
        enabled: bool,
    },
    DiscardDraft {
        undo_id: String,
        draft_revision: u32,
        reviewed: ReviewedDraft,
    },
    UndoThreadAction {
        undo_id: String,
    },
    ForgetThreadAction {
        undo_id: String,
    },
    SetArchived {
        #[ts(optional)]
        undo_id: Option<String>,
        archived: bool,
        #[ts(optional)]
        review: Option<String>,
    },
    DeleteThread {
        #[ts(optional)]
        review: Option<String>,
    },
    ReturnToParent {
        child_id: String,
        answer_revision: String,
        draft_revision: u32,
        reviewed: ReviewedDraft,
        #[ts(optional)]
        mention_at: Option<u32>,
    },
    ForkThread {
        cursor_id: Option<String>,
    },
    ForkFromHere {
        point: MessageCheckpoint,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        worktree: Option<ForkWorktree>,
    },
    EditFromHere {
        point: MessageCheckpoint,
        draft_revision: u32,
    },
    ImportSession {
        listing_id: String,
        session_id: String,
    },
    StashPrompt {
        draft: String,
    },
    AppendDiffComments {
        draft: String,
        feedback: DiffFeedback,
        #[ts(optional)]
        tracked_id: Option<String>,
    },
    AppendPlanComments {
        draft: String,
        comments: Vec<PlanComment>,
    },
    RestoreStashedPrompt {
        id: String,
        draft: String,
    },
    DeleteStashedPrompt {
        id: String,
    },
    UseSuggestion {
        id: String,
    },
    HoldComposer {
        held: bool,
    },
    InsertTextFile {
        id: String,
        revision: u32,
        generation: u32,
        files: Vec<DraftFile>,
    },
    InsertDraftText {
        insertion: DraftInsertion,
        draft_generation: u32,
        draft_files: Vec<DraftFile>,
        text: String,
    },
    SetDraft {
        draft: String,
        // Required for typing. Reviewed replacements carry a complete precondition instead.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        draft_revision: Option<u32>,
        #[ts(optional)]
        reviewed: Option<ReviewedDraft>,
        // A reconnect may race a submit still being handled on the previous socket.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        draft_generation: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        draft_files: Option<Vec<DraftFile>>,
    },
    Pin {
        #[ts(optional)]
        undo_id: Option<String>,
        pinned: bool,
    },
    ClearSetup {
        target: SetupTarget,
    },
    SetSetup {
        target: SetupTarget,
        setup: SessionSetup,
    },
    RenameThread {
        expected_title: String,
        new_title: String,
    },
    SelectModel {
        from: String,
        provider: String,
        model: Option<String>,
        handoff: bool,
    },
    SetNextModel {
        provider: String,
        session_id: String,
        selection: NextModel,
    },
    ChangeProvider {
        provider: String,
    },
    Handoff {
        from: String,
        provider: String,
    },
    Connect,
    Disconnect,
    Stop,
    // Sends text beside the shared draft, attachments and staged model.
    SendIndependent {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        tracked_id: Option<String>,
        expected_provider: String,
        text: String,
    },
    SetBrowserAccess {
        enabled: bool,
    },
    RemoveImage {
        id: String,
    },
    AppendBrowserFeedback {
        expected_provider: String,
        draft: String,
        draft_generation: u32,
        attachment_ids: Vec<String>,
        feedback: String,
        images: Vec<PromptImage>,
    },
    AttachImages {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        expected_provider: Option<String>,
        images: Vec<PromptImage>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        insertion: Option<DraftInsertion>,
    },
    Submit {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        steer_turn: Option<String>,
        // A viewer can send immediately behind its draft save on the same socket.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        after_draft: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        draft_generation: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        expected_provider: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        expected_model: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        draft_files: Option<Vec<DraftFile>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        next_model: Option<NextModel>,
        // One-click starters must still target the same empty composer.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        starter_provider: Option<String>,
        // A pinned phrase is separate from the draft. Reject it if another
        // viewer has started typing, since submission clears the draft.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        empty_draft: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        suggested_draft_id: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        links: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachment_ids: Vec<String>,
    },
    ContinueTask {
        provider: String,
        task_id: String,
        message: String,
    },
    ResumeInterrupted {
        resume_id: String,
    },
    ScheduleQuotaResume {
        ticket: String,
    },
    CancelQuotaResume {
        ticket: String,
    },
    ResumeQuota {
        ticket: String,
    },
    DismissQuota {
        ticket: String,
    },
    RetryPrompt {
        ticket: String,
    },
    DismissPrompt {
        ticket: String,
    },
    Steer {
        turn_id: String,
        text: String,
    },
    SteerQueued {
        turn_id: String,
        id: String,
        revision: Option<String>,
    },
    ResolveSteering {
        ticket: String,
        decision: SteeringDecision,
    },
    ClearQueue {
        revision: String,
    },
    ResumeQueue {
        revision: String,
    },
    EditQueued {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        revision: Option<String>,
        text: String,
        links: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        file_offsets: Option<Vec<u32>>,
    },
    MoveQueued {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        revision: Option<String>,
        order: Vec<String>,
        before_id: Option<String>,
    },
    RemoveQueued {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        revision: Option<String>,
    },
    SendAttachments {
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        share: Option<AttachmentShare>,
        target_id: String,
        #[ts(optional)]
        target_title: Option<String>,
        #[ts(optional)]
        source_files: Option<Vec<DraftFile>>,
        target_provider: String,
        #[ts(optional, type = "number")]
        target_handoff_position: Option<i64>,
        attachment_ids: Vec<String>,
        // Null copies the files to the other draft. Text submits a separate prompt.
        text: Option<String>,
    },
    CloseListing {
        listing_id: String,
    },
    Respond {
        request_id: String,
        option_id: Option<String>,
    },
    Answer {
        request_id: String,
        action: String,
        content: Option<String>,
    },
    RewindThread {
        cursor_id: String,
    },
    ListSessions {
        #[ts(optional)]
        listing_id: Option<String>,
        cursor: Option<String>,
    },
    // Old clients have no execution identity. Decode and refuse these requests.
    CancelWork {
        owner: String,
        kind: String,
        id: String,
    },
    CancelChild {
        session_id: String,
    },
    StopWork {
        run: String,
    },
    DeleteSession {
        listing_id: String,
        session_id: String,
    },
    InspectSession {
        listing_id: String,
        session_id: String,
    },
    ArchiveSession {
        listing_id: String,
        session_id: String,
        archived: bool,
    },
    ManageProviders {
        provider: String,
        session_id: String,
        #[ts(optional)]
        revision: Option<String>,
        action: String,
        data: Option<String>,
    },
    UseCurrentCheckout {
        root: String,
    },
    UseAgentSettings {
        revision: String,
    },
    SetOption {
        config_id: String,
        value: String,
    },
    SetAccessDefault {
        provider: String,
        revision: String,
        expected: Option<String>,
        value: String,
    },
    ConfirmApproval {
        revision: String,
        value: String,
    },
}

use super::*;

#[derive(Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct PublishReview {
    pub repo: String,
    pub branch: String,
    pub head: String,
    pub snapshot: String,
    pub unpublished: String,
    pub base: String,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "step", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum PublishStart {
    Commit,
    Push { head: String },
    Pull { head: String },
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct PublishPlan {
    pub review: PublishReview,
    pub start: PublishStart,
    pub message: String,
    pub base: String,
    pub title: String,
    pub body: String,
    pub draft: bool,
}

#[derive(Serialize, TS)]
#[serde(tag = "state", rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum PublishResult {
    Stopped {
        next: PublishStart,
        error: String,
    },
    Opened {
        #[ts(type = "number")]
        number: u64,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum GitSuggestionKind {
    Commit,
    Pull,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GitSuggestionReview {
    pub revision: String,
    pub provider: String,
    pub model: String,
    pub context: String,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub enum GitSuggestion {
    Commit { message: String },
    Pull { title: String, body: String },
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubIssueDraft {
    pub thread_id: String,
    pub root: String,
    #[ts(optional)]
    pub tracked_id: Option<String>,
    pub repo: String,
    pub id: String,
    pub revision: String,
    pub title: String,
    pub description: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum GithubKind {
    Issue,
    Pull,
    Run,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub enum GithubLinkMode {
    Linked,
    Watching,
    Follow,
    StopFollowing,
    Remove,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[ts(export, export_to = "protocol.ts")]
pub enum GithubAction {
    DefaultBranch,
    Project,
    List {
        kind: GithubKind,
        page: u32,
        state: String,
    },
    Read {
        kind: GithubKind,
        id: String,
    },
    Conversation {
        id: String,
        head: String,
        before: String,
    },
    LookupPull {
        id: String,
    },
    SearchPulls {
        title: String,
    },
    ReviewLines {
        id: String,
        head: String,
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
    },
    History {
        workflow_id: String,
        branch: String,
        page: u32,
    },
    Trends {
        workflow_id: String,
        branch: String,
        days: u8,
    },
    Diff {
        id: String,
        head: String,
    },
    Logs {
        id: String,
        attempt: u32,
    },
    Link {
        kind: GithubKind,
        id: String,
        mode: GithubLinkMode,
        revision: Option<String>,
    },
    Write {
        change: GithubWrite,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[ts(export, export_to = "protocol.ts")]
pub enum GithubWrite {
    CreateIssue {
        title: String,
        body: String,
    },
    CreatePull {
        title: String,
        body: String,
        base: String,
        branch: String,
        head: String,
        draft: bool,
    },
    Update {
        kind: GithubKind,
        id: String,
        title: String,
        body: String,
        state: String,
        updated_at: String,
    },
    Comment {
        id: String,
        body: String,
    },
    Reply {
        id: String,
        thread_id: String,
        head: String,
        path: String,
        original_body: String,
        updated_at: String,
        body: String,
    },
    StartDiscussion {
        id: String,
        head: String,
        target: GithubReviewLine,
        body: String,
    },
    ResolveDiscussion {
        id: String,
        head: String,
        thread_id: String,
        path: String,
        line: u32,
        comment_count: u32,
        revision: String,
        original_body: String,
        updated_at: String,
    },
    Review {
        id: String,
        head: String,
        base: String,
        event: String,
        body: String,
    },
    Merge {
        id: String,
        head: String,
        base: String,
        method: String,
    },
    Rerun {
        id: String,
        head: String,
        attempt: u32,
    },
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubLink {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tracked_id: Option<String>,
    pub repo: String,
    pub kind: GithubKind,
    pub id: String,
    pub title: String,
    pub revision: String,
    pub watching: bool,
    pub status: String,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubPullMatch {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubReviewLine {
    pub path: String,
    pub line: u32,
    pub side: String,
    pub text: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubReviewLines {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<PullPatch>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<u32>,
    pub rows: Vec<GithubPatchRow>,
    pub lines: Vec<GithubReviewLine>,
    pub partial: bool,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct PullPatch {
    pub path: String,
    pub patch: Option<String>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubItem {
    pub id: String,
    pub title: String,
    pub state: String,
    pub author: String,
    pub updated_at: String,
    pub head: String,
    pub base: String,
    pub branch: String,
    pub attempt: u32,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubCheck {
    pub name: String,
    pub status: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubConversation {
    pub entries: Vec<GithubEntry>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
}

#[derive(Serialize, TS)]
#[serde(untagged)]
#[ts(export, export_to = "protocol.ts")]
pub enum GithubPatchRow {
    Context(String),
    Change(usize),
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubEntry {
    pub id: String,
    pub author: String,
    pub time: String,
    pub state: String,
    pub body: String,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubDetail {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation: Option<GithubConversation>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub draft: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mergeable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub local_checks: Option<Vec<LocalCheck>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub issue_revision: Option<String>,
    pub item: GithubItem,
    pub body: String,
    pub comments: Vec<String>,
    pub checks: Vec<GithubCheck>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub review_threads: Option<Vec<GithubReviewThread>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub more_review_threads: Option<bool>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubReviewThread {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolution: Option<GithubResolution>,
    pub id: String,
    pub path: String,
    pub updated_at: String,
    pub line: Option<u32>,
    pub original_line: Option<u32>,
    pub outdated: bool,
    pub diff_hunk: String,
    pub comments: Vec<GithubReviewComment>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubResolution {
    pub node_id: String,
    pub revision: String,
    pub resolved: bool,
    pub can_resolve: bool,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubReviewComment {
    pub id: String,
    pub author: String,
    pub body: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubRun {
    pub id: String,
    pub workflow_id: String,
    pub workflow: String,
    pub title: String,
    pub branch: String,
    pub head: String,
    pub attempt: u32,
    pub state: String,
    pub started_at: String,
    pub duration_seconds: Option<u32>,
    pub url: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubHistory {
    pub items: Vec<GithubRun>,
    pub more: bool,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubRequest {
    pub request_id: String,
    pub repo: String,
    pub action: GithubAction,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubTrends {
    pub previous: GithubPeriod,
    pub current: GithubPeriod,
    pub end: String,
    pub incomplete: bool,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubPeriod {
    pub start: String,
    pub runs: Vec<GithubCountedRun>,
    pub failure_rate: Option<f64>,
    pub median_seconds: Option<f64>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "protocol.ts")]
pub struct GithubCountedRun {
    pub id: String,
    pub attempt: u32,
    pub state: String,
    pub duration_seconds: Option<u32>,
    pub url: String,
}

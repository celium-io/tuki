pub(in crate::runtime) mod admin;
mod app_builder;
mod app_chat;
mod apps;
pub(in crate::runtime) mod commands;
pub(super) mod connection;
pub(in crate::runtime) mod hosts;
pub(in crate::runtime) mod phones;
pub(in crate::runtime) mod push;
pub(super) mod resources;
pub(in crate::runtime) mod snapshots;
mod thread_commands;
use super::{Arc, HashMap, mpsc, terminal};
type PendingReply =
    std::pin::Pin<Box<dyn Future<Output = super::Result<tuki_protocol::WorkspaceReply>> + Send>>;
pub(super) struct Viewer {
    undo: Option<super::conversations::undo::Undo>,
    uploads: super::attachments::Uploads,
    pub(super) search: Option<super::conversations::search::Search>,
    comparison: Option<PendingReply>,
    remote: Option<PendingReply>,
    board: Option<PendingReply>,
    builder: Option<PendingReply>,
    source: Option<PendingReply>,
    source_review: Arc<tokio::sync::Mutex<Option<super::apps::sources::Review>>>,
    preview: Option<tokio::sync::watch::Receiver<Option<tuki_protocol::AppBuilderPreview>>>,
    next_preview: Option<tuki_protocol::AppBuilderPreview>,
    pub(super) connection: Arc<()>,
    held_composers: Vec<String>,
    saved_drafts: HashMap<String, u32>,
    dictation_drafts: std::collections::HashSet<String>,
    pub(super) pending_actions: HashMap<String, terminal::PendingAction>,
    pub(super) terminals: HashMap<String, terminal::Terminal>,
    pub(super) logins: HashMap<String, terminal::Login>,
    idle_review: Option<super::conversations::idle::Review>,
    steering: Option<crate::agent::steering::Confirmation>,
    pub(super) account: Option<terminal::PendingAccount>,
    pub(super) output: mpsc::Sender<terminal::Frame>,
    pub(super) selected: String,
    pub(super) watching: [Option<String>; 2],
    pub(super) visuals: Vec<String>,
    pub(super) previous: snapshots::Previous,
    pub(super) role: ViewerRole,
}

impl Viewer {
    pub(super) fn displays(&self, id: &str) -> bool {
        self.selected == id || self.watching.iter().flatten().any(|side| side == id)
    }

    fn new(
        role: ViewerRole,
        output: mpsc::Sender<terminal::Frame>,
        selected: String,
        watching: Option<String>,
    ) -> Self {
        Self {
            connection: Arc::new(()),
            uploads: Default::default(),
            output,
            terminals: HashMap::new(),
            held_composers: Vec::new(),
            saved_drafts: HashMap::new(),
            dictation_drafts: Default::default(),
            pending_actions: HashMap::new(),
            logins: HashMap::new(),
            account: None,
            steering: None,
            idle_review: None,
            undo: None,
            search: None,
            comparison: None,
            remote: None,
            board: None,
            builder: None,
            source: None,
            source_review: Default::default(),
            preview: None,
            next_preview: None,
            watching: [watching, None],
            selected,
            visuals: vec![],
            previous: snapshots::Previous::default(),
            role,
        }
    }
}

#[derive(Clone)]
pub(super) enum ViewerRole {
    Owner,
    Local,
    Phone(phones::Grant),
}

impl ViewerRole {
    pub(super) fn phone(&self) -> Option<&phones::Grant> {
        match self {
            Self::Phone(grant) => Some(grant),
            Self::Owner | Self::Local => None,
        }
    }
}

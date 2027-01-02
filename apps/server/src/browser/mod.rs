//! The environment's browser. One engine drives every tab over CDP.
//!
//! Tabs run either as native views in the desktop app that launched this server,
//! which relays CDP for them, or in a headless Chromium the server starts itself.
//! Clients that can't show a native view watch a JPEG screencast and send input back.

mod automation;
pub(crate) use automation::{Action, action_schema};
pub mod cdp;
mod chromium;
pub use chromium::dependency_check;
mod diagnostics;
mod dialogs;
mod documents;
mod events;
mod input;
mod interaction;
mod recording;
mod sites;
pub mod socket;
mod stream;
mod transfers;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use axum::extract::ws::Message;
use base64::prelude::{BASE64_STANDARD, Engine as _};
use serde_json::{Value, json};
use tokio::sync::{broadcast, watch};
use tuki_protocol::{
    BrowserHost, BrowserState, BrowserTab, FindMatches, FrameHeader, KeyAction, MouseAction,
    TabKind,
};

use self::cdp::{Cdp, Event};

/// Most tabs open at once across all clients and agents.
const MAX_TABS: usize = 24;
/// Largest HTML document a preview tab accepts.
pub const MAX_HTML: usize = 2 * 1024 * 1024;
/// Longest wait for a page to finish loading before inspecting it.
const READY_TIMEOUT: Duration = Duration::from_secs(15);
/// Viewport of a headless tab before any viewer sizes it.
const DEFAULT_VIEWPORT: (u32, u32) = (1280, 800);
/// Preview documents are served under this host in headless Chromium. `.invalid`
/// never resolves, and every request is intercepted before it could.
const PREVIEW_HOST: &str = "preview.tuki.invalid";
const PREVIEW_POLICY: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; \
style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; \
base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const PAGE_SCRIPT: &str = include_str!(concat!(env!("OUT_DIR"), "/page.js"));

/// Rejects credentials and any scheme that could reach the OS or local files.
pub fn web_url(input: &str) -> Option<String> {
    let lower = input.get(..8)?.to_ascii_lowercase();
    if input.len() > 16_384
        || !(lower.starts_with("http://") || lower.starts_with("https://"))
        || input.chars().any(|c| c.is_control() || c == '\\')
    {
        return None;
    }
    let rest = &input[input.find("//")? + 2..];
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    Some(input.to_owned())
}

/// One encoded frame message, shared by every viewer of the tab.
#[derive(Clone)]
pub struct Frame {
    pub id: Arc<str>,
    pub message: Message,
}

struct Tab {
    diagnostics: Option<Vec<String>>,
    diagnostics_since: f64,
    sites: sites::Visits,
    id: String,
    /// CDP session: the tab ID for desktop tabs, an attach session for headless ones.
    session: String,
    target: Option<HeadlessTarget>,
    kind: TabKind,
    html: Option<String>,
    owner: Option<String>,
    title: String,
    url: String,
    navigation: u64,
    loading: bool,
    error: Option<String>,
    preview_warning: Option<&'static str>,
    can_go_back: bool,
    can_go_forward: bool,
    matches: Option<FindMatches>,
    frame: Option<String>,
    world: Option<i64>,
    dialog: Option<automation::DialogReply>,
    requested: Option<String>,
    /// Until a popup's first commit, a resize can wait for the site's response.
    popup_loading: bool,
    viewer: Option<documents::Viewer>,
    popup_url: Option<String>,
    popup_viewer: Option<documents::Viewer>,
    gesture: Option<(std::time::Instant, documents::Viewer)>,
    document_request: Option<documents::DocumentRequest>,
    challenge: Option<documents::Challenge>,
    pdf: Option<documents::Pdf>,
    pending_dialog: Option<tuki_protocol::BrowserDialog>,
    recording: Option<recording::Recording>,
    desktop_visible: bool,
    blocked_transfer: Option<tuki_protocol::BlockedTransfer>,
    transfer: Option<transfers::Pending>,
    mobile: bool,
    viewport_lock: Arc<tokio::sync::Mutex<()>>,
    /// Screencast frames received, to tell whether a snapshot is still current.
    frames: u64,
}

impl Tab {
    fn record_gesture(&mut self, viewer: documents::Viewer) {
        // A click can open a popup while another viewer's navigation is
        // pending. Keep that request and its certificate prompt with its sender.
        self.gesture = Some((std::time::Instant::now(), viewer.clone()));
        if self.requested.is_none() {
            self.viewer = Some(viewer);
        }
    }

    fn take_popup_viewer(&mut self) -> Option<PopupViewer> {
        let (at, viewer) = self.gesture.take()?;
        if at.elapsed() >= Duration::from_millis(1500) {
            return None;
        }
        // Require space to tell the initiating viewer which tab it opened.
        let event = viewer.clone().try_reserve_owned().ok()?;
        Some(PopupViewer { viewer, event })
    }

    fn clear_activation(&mut self) {
        self.gesture = None;
        self.popup_url = None;
    }

    fn begin_viewer_navigation(&mut self, viewer: Option<documents::Viewer>) {
        if let Some(viewer) = viewer
            && self.owner.is_none()
        {
            self.viewer = Some(viewer);
        }
        self.invalidate_navigation();
    }

    fn invalidate_navigation(&mut self) {
        self.transfer = None;
        self.clear_activation();
        self.requested = None;
        self.popup_loading = false;
        self.document_request = None;
        self.popup_viewer = None;
        self.navigation = self.navigation.wrapping_add(1);
    }

    fn view(&self) -> BrowserTab {
        BrowserTab {
            diagnostics: self.diagnostics.clone(),
            id: self.id.clone(),
            pdf: self
                .pdf
                .as_ref()
                .filter(|p| !p.pending)
                .map(|pdf| pdf.id.clone()),
            kind: self.kind,
            title: self.title.clone(),
            url: self.url.clone(),
            loading: self.loading,
            error: self.error.clone(),
            preview_warning: self.preview_warning.map(str::to_owned),
            can_go_back: self.can_go_back,
            can_go_forward: self.can_go_forward,
            agent_owned: self.owner.is_some(),
            desktop_visible: self.desktop_visible.then_some(true),
            blocked_transfer: self.blocked_transfer.clone(),
            dialog: self.pending_dialog.clone(),
            matches: self.matches,
        }
    }
}

#[derive(Default)]
struct Tabs {
    // A replaced socket may still be waiting for desktop verification.
    next_viewer: u64,
    native_viewer: u64,
    native: Option<documents::Viewer>,
    order: Vec<String>,
    tabs: HashMap<String, Tab>,
    watchers: HashMap<String, usize>,
    /// Desktop popups that are still becoming tabs. A page can close one first.
    popups: HashSet<String>,
}

impl Tabs {
    fn allocate_viewer(&mut self) -> u64 {
        self.next_viewer += 1;
        self.next_viewer
    }

    fn by_session(&mut self, session: &str) -> Option<&mut Tab> {
        self.tabs.values_mut().find(|tab| tab.session == session)
    }
}

/// Open and opening tabs own their storage, even while attaching a target.
/// Disposal always goes to the connection that allocated it.
struct BrowserContext {
    id: String,
    cdp: Cdp,
    generation: u64,
}

impl Drop for BrowserContext {
    fn drop(&mut self) {
        self.cdp.send(
            None,
            "Target.disposeBrowserContext",
            json!({ "browserContextId": self.id }),
        );
    }
}

struct PopupViewer {
    viewer: documents::Viewer,
    event: tokio::sync::mpsc::OwnedPermit<tuki_protocol::BrowserEvent>,
}

/// A popup the desktop app has already opened.
struct DesktopPopup {
    id: String,
    url: String,
    frame: Option<String>,
    viewer: Option<documents::Viewer>,
}

struct HeadlessTarget {
    id: String,
    context: Arc<BrowserContext>,
    detached: bool,
}

impl Drop for HeadlessTarget {
    fn drop(&mut self) {
        if !self.detached {
            self.context
                .cdp
                .send(None, "Target.closeTarget", json!({ "targetId": self.id }));
        }
    }
}

struct Host {
    cdp: Cdp,
    contexts: HashMap<String, Weak<BrowserContext>>,
    personal: Option<Arc<BrowserContext>>,
    process: Option<chromium::Process>,
}

#[derive(Default)]
struct HostState {
    active: Option<Host>,
    generation: u64,
    stopped: bool,
}

struct Inner {
    kind: BrowserHost,
    tabs: Mutex<Tabs>,
    changes: watch::Sender<BrowserState>,
    frames: broadcast::Sender<Frame>,
    host: tokio::sync::Mutex<HostState>,
    /// The host's connection, readable without waiting for a launch in progress.
    live: Mutex<Option<Cdp>>,
}

/// The browser shared by every client and agent of this server.
#[derive(Clone)]
pub struct Browser(Arc<Inner>);

/// Result of reading a page for an agent.
pub struct Snapshot {
    pub title: String,
    pub url: String,
    pub page: Value,
}

impl Browser {
    /// Creates a browser whose tabs live in the desktop app or in headless Chromium.
    pub fn new(kind: BrowserHost) -> Self {
        let state = BrowserState {
            startup: None,
            host: kind,
            active_id: None,
            tabs: Vec::new(),
        };
        Self(Arc::new(Inner {
            kind,
            tabs: Mutex::default(),
            changes: watch::Sender::new(state),
            frames: broadcast::channel(4).0,
            host: tokio::sync::Mutex::default(),
            live: Mutex::new(None),
        }))
    }

    pub fn kind(&self) -> BrowserHost {
        self.0.kind
    }

    pub fn changes(&self) -> watch::Receiver<BrowserState> {
        self.0.changes.subscribe()
    }

    pub fn frames(&self) -> broadcast::Receiver<Frame> {
        self.0.frames.subscribe()
    }

    pub fn list(&self) -> BrowserState {
        self.0.changes.borrow().clone()
    }

    fn tabs(&self) -> std::sync::MutexGuard<'_, Tabs> {
        self.0.tabs.lock().expect("lock poisoned")
    }

    fn publish(&self, tabs: &Tabs) {
        let state = BrowserState {
            startup: None,
            host: self.0.kind,
            active_id: tabs
                .order
                .iter()
                .find(|id| tabs.tabs.get(*id).is_some_and(|tab| tab.owner.is_none()))
                .cloned(),
            tabs: tabs
                .order
                .iter()
                .filter_map(|id| tabs.tabs.get(id))
                .map(Tab::view)
                .collect(),
        };
        self.0.changes.send_if_modified(|current| {
            let changed = *current != state;
            *current = state;
            changed
        });
    }

    fn update(&self, id: &str, change: impl FnOnce(&mut Tab)) {
        let mut tabs = self.tabs();
        if let Some(tab) = tabs.tabs.get_mut(id) {
            change(tab);
            self.publish(&tabs);
        }
    }

    /// Returns the tab's CDP session and connection.
    async fn session(&self, id: &str) -> Result<(Cdp, String), String> {
        let host = self.0.host.lock().await;
        let host = host.active.as_ref().ok_or("The browser is not running.")?;
        let session = self
            .tabs()
            .tabs
            .get(id)
            .map(|tab| tab.session.clone())
            .ok_or("This tab has been closed.")?;
        Ok((host.cdp.clone(), session))
    }

    /// Connects to the tab host, starting headless Chromium on first use.
    async fn connect(&self) -> Result<(Cdp, u64), String> {
        let mut state = self.0.host.lock().await;
        if state.stopped {
            return Err("The browser has shut down.".into());
        }
        if let Some(host) = &state.active {
            if !host.cdp.is_closed() {
                return Ok((host.cdp.clone(), state.generation));
            }
            // The transport can close before its event task gets to detach.
            // Its tabs must not survive a replacement or a failed launch.
            self.take_host(&mut state);
        }
        if self.0.kind == BrowserHost::Desktop {
            return Err("The desktop app's browser is not connected.".into());
        }
        let (cdp, process) = chromium::launch(&self.0.changes).await?;
        state.generation += 1;
        let generation = state.generation;
        self.spawn_events(&cdp, generation);
        cdp.call(
            None,
            "Browser.setDownloadBehavior",
            json!({ "behavior": "deny" }),
        )
        .await?;
        cdp.call(
            None,
            "Target.setAutoAttach",
            json!({"autoAttach":true, "waitForDebuggerOnStart":true, "flatten":true, "filter":[{"type":"page"}]}),
        )
        .await?;
        state.active = Some(Host {
            cdp: cdp.clone(),
            contexts: HashMap::new(),
            personal: None,
            process: Some(process),
        });
        *self.0.live.lock().expect("lock poisoned") = Some(cdp.clone());
        Ok((cdp, generation))
    }

    /// Makes a desktop relay the tab host. Returns the relay's connection and the
    /// messages to forward to it, and drops tabs from any previous relay.
    pub async fn attach_desktop(
        &self,
    ) -> Option<(Cdp, u64, tokio::sync::mpsc::UnboundedReceiver<String>)> {
        let mut state = self.0.host.lock().await;
        if state.stopped {
            return None;
        }
        let (cdp, outgoing) = Cdp::new();
        state.generation += 1;
        let generation = state.generation;
        self.spawn_events(&cdp, generation);
        if let Some(previous) = self.take_host(&mut state) {
            previous.cdp.close();
        }
        state.active = Some(Host {
            cdp: cdp.clone(),
            contexts: HashMap::new(),
            personal: None,
            process: None,
        });
        *self.0.live.lock().expect("lock poisoned") = Some(cdp.clone());
        Some((cdp, generation, outgoing))
    }

    /// Mark shutdown under the launch lock before waiting for Chromium to exit.
    /// Viewer disconnects and late commands can still arrive during that wait.
    pub async fn shutdown(&self) {
        let host = {
            let mut state = self.0.host.lock().await;
            state.stopped = true;
            self.take_host(&mut state)
        };
        if let Some(host) = host {
            if let Some(process) = host.process {
                process.stop(&host.cdp).await;
            }
            host.cdp.close();
        }
    }

    /// Forgets a host that disconnected, unless a newer one replaced it.
    pub async fn detach(&self, generation: u64) {
        let mut state = self.0.host.lock().await;
        if state.generation == generation {
            self.take_host(&mut state);
        }
    }

    fn take_host(&self, state: &mut HostState) -> Option<Host> {
        let host = state.active.take()?;
        *self.0.live.lock().expect("lock poisoned") = None;
        let mut tabs = self.tabs();
        // Viewer sockets can outlive the relay that verified them. A fresh
        // socket must register before the replacement can route native input.
        *tabs = Tabs {
            next_viewer: tabs.next_viewer,
            native_viewer: tabs.next_viewer + 1,
            ..Tabs::default()
        };
        self.publish(&tabs);
        Some(host)
    }

    async fn context(&self, generation: u64, key: &str) -> Result<Arc<BrowserContext>, String> {
        let mut host = self.0.host.lock().await;
        if host.generation != generation {
            return Err("The browser was replaced.".into());
        }
        let host = host.active.as_mut().ok_or("The browser is not running.")?;
        host.contexts
            .retain(|_, context| context.strong_count() > 0);
        if let Some(context) = host.contexts.get(key).and_then(Weak::upgrade) {
            return Ok(context);
        }
        // Receive the allocated ID even if the caller cancels mid-request.
        // Dropping the unclaimed task result then releases the resource.
        let cdp = host.cdp.clone();
        let context = tokio::spawn(async move {
            let result = cdp
                .call(
                    None,
                    "Target.createBrowserContext",
                    json!({"disposeOnDetach":true}),
                )
                .await?;
            let id = result["browserContextId"]
                .as_str()
                .ok_or("No browser context")?
                .to_owned();
            Ok::<_, String>(Arc::new(BrowserContext {
                id,
                cdp,
                generation,
            }))
        })
        .await
        .map_err(|_| "Could not create browser storage.")??;
        host.cdp
            .call(
                None,
                "Browser.setDownloadBehavior",
                json!({"behavior":"deny","eventsEnabled":true,"browserContextId":context.id}),
            )
            .await?;
        if key == "personal" {
            host.personal = Some(context.clone());
        }
        host.contexts
            .insert(key.to_owned(), Arc::downgrade(&context));
        Ok(context)
    }

    async fn new_target(
        &self,
        generation: u64,
        context_key: &str,
    ) -> Result<HeadlessTarget, String> {
        let context = self.context(generation, context_key).await?;
        tokio::spawn(async move {
            let id = context
                .cdp
                .call(
                    None,
                    "Target.createTarget",
                    json!({ "url": "about:blank", "browserContextId": context.id }),
                )
                .await?["targetId"]
                .as_str()
                .ok_or("No target")?
                .to_owned();
            Ok::<_, String>(HeadlessTarget {
                id,
                context,
                detached: false,
            })
        })
        .await
        .map_err(|_| "Could not create a browser tab.")?
    }

    async fn create(
        &self,
        kind: TabKind,
        title: String,
        html: Option<String>,
        owner: Option<String>,
        popup: Option<(HeadlessTarget, String, String)>,
        adopted: Option<DesktopPopup>,
    ) -> Result<String, String> {
        if self.tabs().tabs.len() >= MAX_TABS {
            return Err("Close a tab before opening another one.".into());
        }
        let (cdp, generation) = self.connect().await?;
        let id = adopted
            .as_ref()
            .map(|popup| popup.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        // Each preview gets fresh storage. Web tabs share the user's or the agent's.
        let context_key = match (kind, &owner) {
            (TabKind::Html, _) => format!("preview:{id}"),
            (TabKind::Web, Some(owner)) => format!("agent:{owner}"),
            (TabKind::Web, None) => "personal".to_owned(),
        };
        let opening_url = popup
            .as_ref()
            .map(|(_, url, _)| url.clone())
            .or_else(|| adopted.as_ref().map(|popup| popup.url.clone()));
        let (session, target) = match self.0.kind {
            BrowserHost::Desktop if adopted.is_some() => (id.clone(), None),
            BrowserHost::Desktop => {
                cdp.call(
                    None,
                    "Tuki.createTab",
                    json!({ "tabId": id, "kind": kind, "context": context_key, "html": html }),
                )
                .await?;
                (id.clone(), None)
            }
            BrowserHost::Headless => {
                let (target, attached) = match popup {
                    Some((target, _, session)) => (target, Some(session)),
                    None => (self.new_target(generation, &context_key).await?, None),
                };
                if target.context.generation != generation {
                    return Err("The browser was replaced.".into());
                }
                let session = match attached {
                    Some(session) => session,
                    None => cdp
                        .call(
                            None,
                            "Target.attachToTarget",
                            json!({ "targetId": target.id, "flatten": true }),
                        )
                        .await?["sessionId"]
                        .as_str()
                        .ok_or("No session")?
                        .to_owned(),
                };
                // Set the tab up before viewers see it, so their viewport wins.
                if opening_url.is_some() {
                    // A noopener target can hold Page and Emulation replies until
                    // Runtime resumes. Queue setup before releasing the first request.
                    cdp.send(Some(&session), "Page.enable", json!({}));
                    cdp.send(Some(&session), "Inspector.enable", json!({}));
                    cdp.send(
                        Some(&session),
                        "Emulation.setDeviceMetricsOverride",
                        default_metrics(),
                    );
                } else {
                    prepare(&cdp, &session, kind).await?;
                }
                (session, Some(target))
            }
        };
        // Do not expose an actionable tab ID while interception is unconfirmed.
        if kind == TabKind::Web && owner.is_some() {
            let patterns =
                json!({"patterns":[{"resourceType":"Document","requestStage":"Request"}]});
            if let Err(error) = cdp.call(Some(&session), "Fetch.enable", patterns).await {
                if self.kind() == BrowserHost::Desktop {
                    cdp.send(None, "Tuki.closeTab", json!({"tabId":id}));
                }
                return Err(error);
            }
        }
        // An adopted popup may have finished navigating before Page.enable.
        // Seed its frame before publication so downloads and hash changes can
        // be attributed immediately. Later frameNavigated events replace it.
        // Asking the page would hide the popup until its site responds.
        let opening_popup = opening_url.is_some();
        let frame = if opening_popup {
            match &target {
                Some(target) => Some(target.id.clone()),
                None => adopted.as_ref().and_then(|popup| popup.frame.clone()),
            }
        } else {
            None
        };
        {
            let state = self.0.host.lock().await;
            if state.generation != generation || state.active.is_none() {
                return Err("The browser disconnected while opening the tab.".into());
            }
            let mut tabs = self.tabs();
            if adopted.is_some() && !tabs.popups.remove(&id) {
                return Err("The popup has already closed.".into());
            }
            tabs.tabs.insert(
                id.clone(),
                Tab {
                    diagnostics: (owner.is_some() && kind == TabKind::Web).then(Vec::new),
                    diagnostics_since: 0.0,
                    sites: sites::Visits::default(),
                    id: id.clone(),
                    session: session.clone(),
                    target,
                    kind,
                    html,
                    owner,
                    title,
                    // A paused headless popup can omit its first frameStartedLoading.
                    // Publish the pending navigation before the viewer selects it.
                    loading: opening_popup,
                    url: opening_url.unwrap_or_default(),
                    navigation: 0,
                    error: None,
                    preview_warning: None,
                    can_go_back: false,
                    can_go_forward: false,
                    matches: None,
                    frame,
                    world: None,
                    dialog: None,
                    requested: None,
                    popup_loading: opening_popup,
                    viewer: None,
                    gesture: None,
                    popup_url: None,
                    popup_viewer: adopted.and_then(|popup| popup.viewer),
                    document_request: None,
                    challenge: None,
                    pdf: None,
                    pending_dialog: None,
                    recording: None,
                    desktop_visible: false,
                    blocked_transfer: None,
                    transfer: None,
                    mobile: false,
                    viewport_lock: Arc::default(),
                    frames: 0,
                },
            );
            tabs.order.push(id.clone());
            self.publish(&tabs);
        }
        let prepared = async {
            // Chromium replays buffered diagnostics when these domains are enabled.
            // Register the tab first so an exception during Electron's initial load is visible.
            if kind == TabKind::Html
                || self
                    .tabs()
                    .tabs
                    .get(&id)
                    .is_some_and(|t| t.diagnostics.is_some())
            {
                cdp.send(Some(&session), "Runtime.enable", json!({}));
                cdp.send(Some(&session), "Log.enable", json!({}));
            }
            match self.0.kind {
                // Electron holds CDP calls for a view that hasn't loaded anything until
                // its first navigation, so a new web tab can't wait for this reply.
                BrowserHost::Desktop if kind == TabKind::Web => {
                    cdp.send(Some(&session), "Page.enable", json!({}));
                }
                // The desktop app loads its previews itself while creating the view.
                BrowserHost::Desktop => {
                    cdp.call(Some(&session), "Page.enable", json!({})).await?;
                }
                BrowserHost::Headless if kind == TabKind::Html => {
                    cdp.call(
                        Some(&session),
                        "Page.navigate",
                        json!({ "url": preview_url(&id) }),
                    )
                    .await?;
                }
                BrowserHost::Headless => {}
            }
            Ok::<_, String>(())
        }
        .await;
        if let Err(error) = prepared {
            self.close(&id).await;
            return Err(error);
        }
        Ok(id)
    }

    /// Opens a web tab, optionally at an address. Agent tabs pass their owner.
    pub async fn open(&self, url: Option<&str>, owner: Option<String>) -> Result<String, String> {
        self.open_for(url, owner, None).await
    }
    async fn open_for(
        &self,
        url: Option<&str>,
        owner: Option<String>,
        viewer: Option<documents::Viewer>,
    ) -> Result<String, String> {
        let url = url
            .map(|url| {
                web_url(url).ok_or("Use an HTTP or HTTPS address without embedded credentials.")
            })
            .transpose()?;
        let title = url
            .as_deref()
            .and_then(|u| u.split("//").nth(1)?.split('/').next())
            .unwrap_or("New tab")
            .to_owned();
        let id = self
            .create(TabKind::Web, title, None, owner, None, None)
            .await?;
        if let Some(v) = viewer {
            self.bind_viewer(&id, v, false);
        }
        if let Some(url) = url {
            self.navigate(&id, &url).await?;
        }
        Ok(id)
    }

    /// Renders self-contained HTML in an offline tab.
    pub async fn render(
        &self,
        html: String,
        title: Option<&str>,
        owner: Option<String>,
    ) -> Result<String, String> {
        if html.len() > MAX_HTML {
            return Err("Use an HTML document under 2 MiB.".into());
        }
        let title = title
            .map(|t| t.trim().chars().take(256).collect::<String>())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| "HTML preview".into());
        self.create(TabKind::Html, title, Some(html), owner, None, None)
            .await
    }

    pub fn owns(&self, id: &str, owner: &str) -> bool {
        self.tabs()
            .tabs
            .get(id)
            .is_some_and(|tab| tab.owner.as_deref() == Some(owner))
    }

    pub fn source(&self, id: &str) -> Result<String, String> {
        let tabs = self.tabs();
        let tab = tabs.tabs.get(id).ok_or("This tab has been closed.")?;
        Ok(tab.html.clone().unwrap_or_default())
    }

    pub async fn navigate(&self, id: &str, url: &str) -> Result<(), String> {
        self.navigate_for(id, url, None).await
    }
    async fn navigate_for(
        &self,
        id: &str,
        url: &str,
        viewer: Option<documents::Viewer>,
    ) -> Result<(), String> {
        let url =
            web_url(url).ok_or("Use an HTTP or HTTPS address without embedded credentials.")?;
        let (cdp, session) = self.session(id).await?;
        let (navigation, previous_url) = {
            let mut tabs = self.tabs();
            let tab = tabs.tabs.get_mut(id).ok_or("This tab has been closed.")?;
            if tab.kind != TabKind::Web {
                return Err("Open a web tab to navigate.".into());
            }
            if tab.pending_dialog.is_some() || tab.challenge.is_some() {
                return Err("Answer the website message first.".into());
            }
            tab.begin_viewer_navigation(viewer);
            tab.requested = reqwest::Url::parse(&url).ok().map(|mut u| {
                u.set_fragment(None);
                u.to_string()
            });
            if tab.url.is_empty() {
                tab.url.clone_from(&url);
            }
            tab.error = None;
            // Readers wait for this until Chromium reports the load has stopped.
            tab.loading = true;
            let started = (tab.navigation, tab.url.clone());
            self.publish(&tabs);
            started
        };
        // Page.navigate answers only once the response commits, which a slow server can
        // hold off indefinitely. Report failures from the background like a browser does.
        let browser = self.clone();
        let id = id.to_owned();
        tokio::spawn(async move {
            if browser
                .tabs()
                .tabs
                .get(&id)
                .is_none_or(|tab| tab.navigation != navigation)
            {
                return;
            }
            let result = browser
                .navigation_call(&cdp, &session, "Page.navigate", json!({ "url": url }))
                .await;
            let error = match result {
                Ok(result) => result["errorText"].as_str().map(str::to_owned),
                Err(error) => Some(error),
            };
            if let Some(error) = error.filter(|e| !e.is_empty() && e != "net::ERR_ABORTED") {
                let message = format!("This page could not be loaded ({error}).");
                browser.update(&id, |tab| {
                    // Stay, another navigation or a committed redirect can
                    // overtake an earlier response from the page host.
                    if tab.navigation != navigation || tab.url != previous_url {
                        return;
                    }
                    tab.requested = None;
                    tab.loading = false;
                    tab.url = url;
                    tab.pdf = None;
                    tab.error = Some(message);
                });
            }
        });
        Ok(())
    }

    async fn history_step(
        &self,
        id: &str,
        step: i64,
        viewer: Option<documents::Viewer>,
    ) -> Result<(), String> {
        let (cdp, session) = self.session(id).await?;
        let navigation = self
            .tabs()
            .tabs
            .get(id)
            .ok_or("This tab has been closed.")?
            .navigation;
        let history = cdp
            .call(Some(&session), "Page.getNavigationHistory", json!({}))
            .await?;
        let index = history["currentIndex"].as_i64().unwrap_or(0) + step;
        let entry = usize::try_from(index)
            .ok()
            .and_then(|i| history["entries"].get(i))
            .ok_or("There is no page to go to.")?;
        {
            let mut tabs = self.tabs();
            let tab = tabs.tabs.get_mut(id).ok_or("This tab has been closed.")?;
            if tab.navigation != navigation
                || tab.pending_dialog.is_some()
                || tab.challenge.is_some()
            {
                return Err("The page changed. Try again.".into());
            }
            tab.begin_viewer_navigation(viewer);
        }
        self.navigation_call(
            &cdp,
            &session,
            "Page.navigateToHistoryEntry",
            json!({ "entryId": entry["id"] }),
        )
        .await?;
        Ok(())
    }

    pub async fn back(&self, id: &str) -> Result<(), String> {
        self.history_step(id, -1, None).await
    }

    pub async fn forward(&self, id: &str) -> Result<(), String> {
        self.history_step(id, 1, None).await
    }

    pub async fn reload(&self, id: &str) -> Result<(), String> {
        self.reload_for(id, None).await
    }

    async fn reload_for(&self, id: &str, viewer: Option<documents::Viewer>) -> Result<(), String> {
        let retry = {
            let tabs = self.tabs();
            let tab = tabs.tabs.get(id).ok_or("This tab has been closed.")?;
            if tab.challenge.is_some() {
                return Err("Answer the website request first.".into());
            }
            (tab.error.is_some() && tab.kind == TabKind::Web && !tab.url.is_empty())
                .then(|| tab.url.clone())
        };
        if let Some(url) = retry {
            return self.navigate_for(id, &url, viewer).await;
        }
        let (cdp, session) = self.session(id).await?;
        {
            let mut tabs = self.tabs();
            let tab = tabs.tabs.get_mut(id).ok_or("This tab has been closed.")?;
            if tab.challenge.is_some() || tab.pending_dialog.is_some() {
                return Err("Answer the website request first.".into());
            }
            tab.begin_viewer_navigation(viewer);
        }
        self.navigation_call(&cdp, &session, "Page.reload", json!({}))
            .await
            .map(drop)
    }

    pub async fn stop(&self, id: &str) -> Result<(), String> {
        let (cdp, session) = self.session(id).await?;
        self.update(id, |tab| {
            tab.invalidate_navigation();
            if let Some(challenge) = tab.challenge.take() {
                challenge.finish(&cdp, &session, false, String::new(), String::new());
            }
            tab.loading = false;
        });
        cdp.call(Some(&session), "Page.stopLoading", json!({}))
            .await
            .map(drop)
    }

    pub async fn close(&self, id: &str) {
        if self.forget(id)
            && self.kind() == BrowserHost::Desktop
            && let Some(cdp) = self.cdp_now()
        {
            cdp.send(None, "Tuki.closeTab", json!({ "tabId": id }));
        }
    }
}

fn preview_url(id: &str) -> String {
    format!("https://{id}.{PREVIEW_HOST}/")
}

fn encode_frame(id: &str, params: &Value) -> Option<Frame> {
    let jpeg = BASE64_STANDARD.decode(params["data"].as_str()?).ok()?;
    let metadata = &params["metadata"];
    frame(
        id,
        &metadata["deviceWidth"],
        &metadata["deviceHeight"],
        &jpeg,
    )
}

/// Packs a JPEG of a tab's viewport, `width` by `height` CSS pixels, for viewers.
fn frame(id: &str, width: &Value, height: &Value, jpeg: &[u8]) -> Option<Frame> {
    let header = FrameHeader {
        id: id.to_owned(),
        width: width.as_f64().unwrap_or(0.0).round() as u32,
        height: height.as_f64().unwrap_or(0.0).round() as u32,
    };
    let header = serde_json::to_vec(&header).ok()?;
    let length = u16::try_from(header.len()).ok()?;
    let mut message = Vec::with_capacity(2 + header.len() + jpeg.len());
    message.extend_from_slice(&length.to_be_bytes());
    message.extend_from_slice(&header);
    message.extend_from_slice(jpeg);
    Some(Frame {
        id: id.into(),
        message: Message::Binary(message.into()),
    })
}

async fn main_frame_id(cdp: &Cdp, session: &str) -> Result<String, String> {
    Ok(cdp
        .call(Some(session), "Page.getFrameTree", json!({}))
        .await?["frameTree"]["frame"]["id"]
        .as_str()
        .ok_or("The page has no frame.")?
        .to_owned())
}

fn default_metrics() -> Value {
    let (width, height) = DEFAULT_VIEWPORT;
    json!({ "width": width, "height": height, "deviceScaleFactor": 1, "mobile": false })
}

/// Enables what a headless tab needs: page events, crash reports, its default
/// viewport, and for previews the interception that serves them offline.
async fn prepare(cdp: &Cdp, session: &str, kind: TabKind) -> Result<(), String> {
    let session = Some(session);
    cdp.call(session, "Page.enable", json!({})).await?;
    cdp.call(session, "Inspector.enable", json!({})).await?;
    cdp.call(
        session,
        "Emulation.setDeviceMetricsOverride",
        default_metrics(),
    )
    .await?;
    if kind == TabKind::Html {
        cdp.call(
            session,
            "Fetch.enable",
            json!({ "patterns": [{ "urlPattern": "*" }] }),
        )
        .await?;
    }
    Ok(())
}
/// Starts streaming a tab's frames. Restarting an active screencast is harmless.
fn start_screencast(cdp: &Cdp, session: &str) {
    cdp.send(
        Some(session),
        "Page.startScreencast",
        json!({ "format": "jpeg", "quality": 70, "maxWidth": 3840, "maxHeight": 2160, "everyNthFrame": 1 }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_web_addresses_are_allowed() {
        assert!(web_url("https://example.com/a?b#c").is_some());
        assert!(web_url("HTTP://localhost:3000").is_some());
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://user:pw@example.com/",
            "https://",
            "http://a\\b",
            "https://example.com/\n",
            "chrome://settings",
        ] {
            assert!(web_url(bad).is_none(), "{bad} should be rejected");
        }
    }
}

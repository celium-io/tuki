use super::*;

impl Browser {
    pub(super) fn spawn_events(&self, cdp: &Cdp, generation: u64) {
        let mut events = cdp.subscribe();
        let browser = self.clone();
        let cdp = cdp.clone();
        tokio::spawn(async move {
            loop {
                match events.recv().await {
                    Ok(event) if event.method == cdp::CLOSED => break,
                    Ok(event) => browser.handle(&cdp, &event),
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        tracing::warn!(skipped, "browser events dropped");
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            browser.detach(generation).await;
        });
    }

    fn handle(&self, cdp: &Cdp, event: &Event) {
        let params = &event.params;
        let text = |key: &str| params.get(key).and_then(Value::as_str).unwrap_or_default();
        let session = event.session.as_deref();
        match event.method.as_str() {
            "Runtime.exceptionThrown" | "Log.entryAdded" => {
                let mut tabs = self.tabs();
                let Some(tab) = session.and_then(|s| tabs.by_session(s)) else {
                    return;
                };
                if tab.kind != TabKind::Html {
                    return;
                }
                // Never send guest-provided console text, stack traces or URLs to viewers.
                let warning = if event.method == "Runtime.exceptionThrown" {
                    let description = params["exceptionDetails"]["exception"]["description"]
                        .as_str()
                        .unwrap_or_default();
                    if description.contains("document is sandboxed")
                        && (description.contains("'localStorage'")
                            || description.contains("'sessionStorage'"))
                    {
                        "A script stopped because browser storage is blocked offline."
                    } else {
                        "A script failed in this offline preview. Check the source or run the project."
                    }
                } else if params["entry"]["source"] == "security"
                    && params["entry"]["level"] == "error"
                    && tab.preview_warning.is_none()
                {
                    "Offline preview blocked a resource. Linked files and network requests are unavailable."
                } else {
                    return;
                };
                if tab.preview_warning != Some(warning) {
                    tab.preview_warning = Some(warning);
                    self.publish(&tabs);
                }
            }
            "Page.frameNavigated" => {
                let frame = &params["frame"];
                if frame.get("parentId").is_some() {
                    return;
                }
                let url = frame["url"].as_str().unwrap_or_default().to_owned();
                let id = self.on_session(session, |tab| {
                    tab.clear_activation();
                    tab.requested = None;
                    tab.popup_loading = false;
                    tab.document_request = None;
                    if url != "about:blank" {
                        tab.popup_viewer = None;
                    }
                    if let Some(pdf) = tab.pdf.as_mut() {
                        if pdf.pending && pdf.url == url {
                            pdf.pending = false;
                        } else {
                            tab.pdf = None;
                        }
                    }
                    if let Some(challenge) = tab.challenge.take() {
                        challenge.finish(cdp, &tab.session, false, String::new(), String::new());
                    }
                    tab.frame = frame["id"].as_str().map(str::to_owned);
                    tab.blocked_transfer = None;
                    tab.world = None;
                    tab.dialog = None;
                    tab.pending_dialog = None;
                    tab.matches = None;
                    if url.starts_with("chrome-error://") {
                        tab.error
                            .get_or_insert_with(|| "This page could not be loaded.".into());
                    } else if tab.kind == TabKind::Web
                        && let Some(url) = web_url(&url)
                    {
                        tab.url = url;
                    }
                });
                if let Some(id) = id {
                    // A screencast started while the page was being swapped fails, and a
                    // new renderer may not inherit it, so restart it for watched tabs.
                    if self.tabs().watchers.get(&id).is_some_and(|n| *n > 0)
                        && let Some(session) = session
                    {
                        start_screencast(cdp, session);
                    }
                    self.refresh(id);
                }
            }
            "Page.navigatedWithinDocument" => {
                let url = text("url").to_owned();
                let id = self.on_session(session, |tab| {
                    if tab.frame.as_deref() == Some(text("frameId"))
                        && tab.kind == TabKind::Web
                        && let Some(url) = web_url(&url)
                    {
                        tab.url = url;
                    }
                });
                if let Some(id) = id {
                    self.refresh(id);
                }
            }
            "Page.frameStartedLoading" | "Page.frameStoppedLoading" => {
                let started = event.method.ends_with("StartedLoading");
                let id = self.on_session(session, |tab| {
                    if tab.frame.is_none() || tab.frame.as_deref() == Some(text("frameId")) {
                        tab.loading = started;
                        if !started {
                            tab.requested = None;
                            tab.popup_loading = false;
                        }
                        // Electron can commit the first response before Page.enable produces a frame event.
                        if !started
                            && let Some(pdf) = tab.pdf.as_mut()
                            && pdf.pending
                        {
                            pdf.pending = false;
                            tab.url.clone_from(&pdf.url);
                        }
                        if started {
                            tab.error = None;
                            tab.preview_warning = None;
                        }
                    }
                });
                if let (Some(id), false) = (id, started) {
                    self.refresh(id);
                }
            }
            "Page.javascriptDialogOpening" | "Tuki.dialog" => {
                if let Some(session) = session {
                    self.open_dialog(cdp, session, params);
                }
            }
            "Page.javascriptDialogClosed" => {
                self.on_session(session, |tab| tab.pending_dialog = None);
            }
            "Page.screencastFrame" => {
                cdp.send(
                    session,
                    "Page.screencastFrameAck",
                    json!({ "sessionId": params["sessionId"] }),
                );
                let Some(id) = session.and_then(|s| {
                    let mut tabs = self.tabs();
                    let tab = tabs.by_session(s)?;
                    tab.frames = tab.frames.wrapping_add(1);
                    Some(tab.id.clone())
                }) else {
                    return;
                };
                if let Some(frame) = encode_frame(&id, params) {
                    let _ = self.0.frames.send(frame);
                }
            }
            "Fetch.requestPaused" => {
                if let Some(session) = session
                    && self
                        .tabs()
                        .by_session(session)
                        .is_some_and(|tab| tab.kind == TabKind::Web)
                {
                    self.response(cdp, session, params);
                } else {
                    self.serve_preview(cdp, session, params)
                }
            }
            "Tuki.popupLogin" if self.kind() == BrowserHost::Desktop => {
                if let Some(session) = session {
                    self.challenge(cdp, session, params, false);
                }
            }
            "Fetch.authRequired" | "Security.certificateError" => {
                if let Some(session) = session {
                    self.challenge(
                        cdp,
                        session,
                        params,
                        event.method == "Security.certificateError",
                    );
                }
            }
            "Inspector.targetCrashed" => {
                self.on_session(session, |tab| {
                    tab.invalidate_navigation();
                    tab.pending_dialog = None;
                    tab.loading = false;
                    tab.error = Some("This tab stopped. Reload to try again.".into());
                });
            }
            "Page.windowOpen" => {
                let mut tabs = self.tabs();
                if let Some(tab) = session.and_then(|s| tabs.by_session(s)) {
                    tab.popup_url = web_url(text("url"));
                }
            }
            "Target.attachedToTarget" if params["waitingForDebugger"] == true => {
                // A new target initially has no URL. Pause it before any network
                // traffic, then use the opener's windowOpen event to check intent.
                let info = &params["targetInfo"];
                let child = text("sessionId");
                if let (Some(opener), Some(id)) =
                    (info["openerId"].as_str(), info["targetId"].as_str())
                {
                    self.adopt_popup(cdp, opener, id, child);
                } else {
                    // Ordinary tabs get their dedicated session during create().
                    cdp.send(Some(child), "Runtime.runIfWaitingForDebugger", json!({}));
                    cdp.send(None, "Target.detachFromTarget", json!({"sessionId":child}));
                }
            }
            "Target.detachedFromTarget" => {
                let gone = self.tabs().by_session(text("sessionId")).map(|tab| {
                    if let Some(target) = &mut tab.target {
                        target.detached = true;
                    }
                    tab.id.clone()
                });
                if let Some(id) = gone {
                    self.forget(&id);
                }
            }
            "Tuki.gesture" => {
                let mut tabs = self.tabs();
                let viewer = tabs.native.clone();
                if let Some(tab) = session.and_then(|s| tabs.by_session(s))
                    && tab.desktop_visible
                    && tab.owner.is_none()
                    && tab.challenge.is_none()
                    && let Some(viewer) = viewer
                {
                    tab.record_gesture(viewer);
                }
            }
            "Tuki.visibility" => {
                self.on_session(session, |tab| {
                    tab.desktop_visible = params["visible"] == true;
                    if tab.desktop_visible {
                        tab.mobile = false;
                    }
                });
            }
            "Tuki.download" | "Browser.downloadWillBegin" | "Page.fileChooserOpened" => {
                let mut tabs = self.tabs();
                if let Some(tab) = tabs.tabs.values_mut().find(|tab| match session {
                    Some(id) => tab.session == id,
                    None => tab.frame.as_deref() == Some(text("frameId")),
                }) {
                    let id = uuid::Uuid::new_v4().to_string();
                    tab.blocked_transfer = Some(if event.method == "Page.fileChooserOpened" {
                        tuki_protocol::BlockedTransfer::Upload { id }
                    } else {
                        tuki_protocol::BlockedTransfer::Download { id }
                    });
                    self.publish(&tabs);
                }
            }
            // Desktop relay events.
            "Tuki.popup" => {
                let frame = params["frameId"].as_str().map(str::to_owned);
                self.popup(cdp, text("tabId"), text("childId"), text("url"), frame);
            }
            "Tuki.tabClosed" => {
                self.forget(text("tabId"));
            }
            "Tuki.crashed" => self.update(text("tabId"), |tab| {
                tab.invalidate_navigation();
                tab.pending_dialog = None;
                tab.loading = false;
                tab.error = Some("This tab stopped. Reload to try again.".into());
            }),
            _ => {}
        }
    }

    fn on_session(&self, session: Option<&str>, change: impl FnOnce(&mut Tab)) -> Option<String> {
        let mut tabs = self.tabs();
        let tab = tabs.by_session(session?)?;
        change(tab);
        let id = tab.id.clone();
        self.publish(&tabs);
        Some(id)
    }

    /// The page that opened a popup stays frozen until the popup resumes.
    /// Closing it early drops the resume and releases held requests, so wait
    /// for the reply. Fetch holds the first navigation. The URL block also
    /// stops requests the opener makes through the popup's blank page.
    fn deny_popup(cdp: &Cdp, id: &str, session: &str) {
        cdp.send(Some(session), "Fetch.enable", json!({}));
        cdp.send(Some(session), "Network.enable", json!({}));
        cdp.send(
            Some(session),
            "Network.setBlockedURLs",
            json!({"urls":["*"]}),
        );
        let (cdp, id, session) = (cdp.clone(), id.to_owned(), session.to_owned());
        tokio::spawn(async move {
            let _ = cdp
                .call(Some(&session), "Runtime.runIfWaitingForDebugger", json!({}))
                .await;
            cdp.send(None, "Target.closeTarget", json!({"targetId":id}));
        });
    }

    fn adopt_popup(&self, cdp: &Cdp, opener: &str, id: &str, session: &str) {
        let source = self.tabs().tabs.values_mut().find_map(|tab| {
            let target = tab.target.as_ref()?;
            if tab.kind != TabKind::Web || target.id != opener {
                return None;
            }
            let context = target.context.clone();
            let viewer = tab.take_popup_viewer();
            if tab.owner.is_none() && viewer.is_none() {
                return None;
            }
            Some((
                tab.id.clone(),
                tab.owner.clone(),
                context,
                viewer,
                tab.popup_url.take()?,
            ))
        });
        let Some((opener, owner, context, viewer, url)) = source else {
            Self::deny_popup(cdp, id, session);
            return;
        };
        let target = HeadlessTarget {
            id: id.into(),
            context,
            // Dropping this must not close the popup until it can resume.
            detached: true,
        };
        let popup = id.to_owned();
        let browser = self.clone();
        let session = session.to_owned();
        let cdp = cdp.clone();
        tokio::spawn(async move {
            if let Ok(id) = browser
                .create(
                    TabKind::Web,
                    "New tab".into(),
                    None,
                    owner,
                    Some((target, url, session.clone())),
                    None,
                )
                .await
            {
                browser.popup_ready(opener, id.clone(), viewer);
                let mut tabs = browser.tabs();
                if let Some(target) = tabs.tabs.get_mut(&id).and_then(|tab| tab.target.as_mut()) {
                    target.detached = false;
                    cdp.send(Some(&session), "Runtime.runIfWaitingForDebugger", json!({}));
                    return;
                }
            }
            // It could not become a tab, or another viewer has already closed it.
            Self::deny_popup(&cdp, &popup, &session);
        });
    }

    fn popup_ready(&self, opener: String, id: String, viewer: Option<PopupViewer>) {
        self.refresh(id.clone());
        if let Some(PopupViewer { viewer, event }) = viewer {
            self.bind_viewer(&id, viewer, false);
            event.send(tuki_protocol::BrowserEvent::Popup { opener, tab: id });
        }
    }

    fn popup(&self, cdp: &Cdp, opener: &str, child: &str, url: &str, frame: Option<String>) {
        if self.kind() != BrowserHost::Desktop || uuid::Uuid::parse_str(child).is_err() {
            return;
        }
        let source = {
            let mut tabs = self.tabs();
            let source = tabs
                .tabs
                .get_mut(opener)
                .filter(|tab| tab.kind == TabKind::Web)
                .map(|tab| (tab.owner.clone(), tab.take_popup_viewer()))
                .filter(|(owner, viewer)| owner.is_some() || viewer.is_some());
            // Register it under the same lock. A close that arrives next must
            // find it, and a relay that replaces this one must not.
            if source.is_some() {
                tabs.popups.insert(child.to_owned());
            }
            source
        };
        let cdp = cdp.clone();
        let browser = self.clone();
        let opener = opener.to_string();
        let child = child.to_string();
        let url = web_url(url);
        tokio::spawn(async move {
            if let (Some((owner, viewer)), Some(url)) = (source, url)
                && let Ok(id) = browser
                    .create(
                        TabKind::Web,
                        "New tab".into(),
                        None,
                        owner,
                        None,
                        Some(DesktopPopup {
                            id: child.clone(),
                            url,
                            frame,
                            viewer: viewer.as_ref().map(|popup| popup.viewer.clone()),
                        }),
                    )
                    .await
            {
                browser.popup_ready(opener, id, viewer);
            } else {
                browser.tabs().popups.remove(&child);
                cdp.send(None, "Tuki.closeTab", json!({"tabId":child}));
            }
        });
    }

    /// Reads history and title after the page changes.
    pub(super) fn refresh(&self, id: String) {
        let browser = self.clone();
        tokio::spawn(async move {
            let Ok((cdp, session)) = browser.session(&id).await else {
                return;
            };
            let history = cdp
                .call(Some(&session), "Page.getNavigationHistory", json!({}))
                .await
                .unwrap_or_default();
            let index = history["currentIndex"].as_u64().unwrap_or(0);
            let count = history["entries"].as_array().map_or(0, Vec::len) as u64;
            let title = cdp
                .call(
                    Some(&session),
                    "Runtime.evaluate",
                    json!({ "expression": "document.title", "returnByValue": true }),
                )
                .await
                .ok()
                .and_then(|result| result["result"]["value"].as_str().map(str::to_owned));
            browser.update(&id, |tab| {
                tab.can_go_back = index > 0;
                tab.can_go_forward = index + 1 < count;
                if tab.kind == TabKind::Web {
                    match title.map(|t| t.trim().chars().take(256).collect::<String>()) {
                        Some(title) if !title.is_empty() => tab.title = title,
                        _ => {
                            if let Some(host) =
                                tab.url.split("//").nth(1).and_then(|r| r.split('/').next())
                            {
                                tab.title = host.to_owned();
                            }
                        }
                    }
                }
            });
        });
    }

    fn serve_preview(&self, cdp: &Cdp, session: Option<&str>, params: &Value) {
        let request = params["requestId"].clone();
        let url = params["request"]["url"].as_str().unwrap_or_default();
        let html = session.and_then(|session| {
            let mut tabs = self.tabs();
            let tab = tabs.by_session(session)?;
            (url == preview_url(&tab.id))
                .then(|| tab.html.clone())
                .flatten()
        });
        match html {
            Some(html) => {
                let headers = [
                    ("Content-Type", "text/html; charset=utf-8"),
                    ("Content-Security-Policy", PREVIEW_POLICY),
                    ("Cache-Control", "no-store"),
                    (
                        "Permissions-Policy",
                        "camera=(), microphone=(), geolocation=(), display-capture=()",
                    ),
                ];
                cdp.send(
                    session,
                    "Fetch.fulfillRequest",
                    json!({
                        "requestId": request,
                        "responseCode": 200,
                        "responseHeaders": headers.map(|(name, value)| json!({ "name": name, "value": value })),
                        "body": BASE64_STANDARD.encode(html),
                    }),
                );
            }
            None => cdp.send(
                session,
                "Fetch.failRequest",
                json!({ "requestId": request, "errorReason": "BlockedByClient" }),
            ),
        }
    }

    /// Drop the target and its storage before viewers can observe the removal.
    pub(super) fn forget(&self, id: &str) -> bool {
        let mut tabs = self.tabs();
        tabs.popups.remove(id);
        if tabs.tabs.remove(id).is_none() {
            return false;
        }
        tabs.order.retain(|t| t != id);
        tabs.watchers.remove(id);
        self.publish(&tabs);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc::UnboundedReceiver;

    fn command(raw: String, method: &str) -> Value {
        let cmd: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(cmd["method"], method);
        cmd
    }

    async fn agent_tab() -> (Browser, Cdp, UnboundedReceiver<String>, String) {
        headless_tab(Some("agent".into())).await
    }

    async fn headless_tab(
        owner: Option<String>,
    ) -> (Browser, Cdp, UnboundedReceiver<String>, String) {
        let browser = Browser::new(BrowserHost::Headless);
        let (cdp, _, mut out) = browser.attach_desktop().await.unwrap();
        let opening = tokio::spawn({
            let browser = browser.clone();
            async move { browser.open(None, owner).await }
        });
        for (method, result) in [
            (
                "Target.createBrowserContext",
                json!({"browserContextId":"first"}),
            ),
            ("Browser.setDownloadBehavior", json!({})),
            ("Target.createTarget", json!({"targetId":"page"})),
            ("Target.attachToTarget", json!({"sessionId":"session"})),
            ("Page.enable", json!({})),
            ("Inspector.enable", json!({})),
            ("Emulation.setDeviceMetricsOverride", json!({})),
        ] {
            let cmd = command(out.recv().await.unwrap(), method);
            cdp.receive(&json!({"id":cmd["id"],"result":result}).to_string());
        }
        let tab = opening.await.unwrap().unwrap();
        (browser, cdp, out, tab)
    }

    /// Closing the popup first makes Chromium drop the resume, which leaves the
    /// page that opened it frozen.
    async fn refuses_popup(browser: &Browser, cdp: &Cdp, out: &mut UnboundedReceiver<String>) {
        let mut next = async |method: &str| {
            let raw = tokio::time::timeout(Duration::from_secs(2), out.recv()).await;
            let cmd: Value = serde_json::from_str(&raw.unwrap().unwrap()).unwrap();
            assert_eq!(cmd["method"], method, "refused a popup out of order");
            cmd
        };
        let hold = next("Fetch.enable").await;
        assert_eq!(hold["sessionId"], "paused");
        assert_eq!(hold["params"], json!({}), "left some requests unheld");
        next("Network.enable").await;
        let block = next("Network.setBlockedURLs").await;
        assert_eq!(block["sessionId"], "paused");
        assert_eq!(block["params"]["urls"], json!(["*"]));
        let resume = next("Runtime.runIfWaitingForDebugger").await;
        assert_eq!(resume["sessionId"], "paused");
        browser.handle(
            cdp,
            &Event {
                method: "Fetch.requestPaused".into(),
                params: json!({"requestId":"first","request":{"url":"https://example.org/"}}),
                session: Some("paused".into()),
            },
        );
        let failed = next("Fetch.failRequest").await;
        assert_eq!(failed["sessionId"], "paused");
        assert_eq!(failed["params"]["requestId"], "first");
        cdp.receive(&json!({"id":resume["id"],"result":{}}).to_string());
        let closed = next("Target.closeTarget").await;
        assert_eq!(closed["params"]["targetId"], "child");
        assert_eq!(browser.list().tabs.len(), 1);
    }

    #[tokio::test]
    async fn refused_popup_resumes_before_it_closes() {
        let (browser, cdp, mut out, _) = agent_tab().await;
        // No windowOpen event, so nothing says which address the page wanted.
        browser.adopt_popup(&cdp, "page", "child", "paused");
        refuses_popup(&browser, &cdp, &mut out).await;
    }

    #[tokio::test]
    async fn failed_popup_creation_resumes_before_it_closes() {
        let (browser, cdp, mut out, tab) = agent_tab().await;
        browser.update(&tab, |t| t.popup_url = Some("https://example.org/".into()));
        // The host was replaced between accepting the gesture and creating the tab.
        browser.0.host.lock().await.generation += 1;
        browser.adopt_popup(&cdp, "page", "child", "paused");
        refuses_popup(&browser, &cdp, &mut out).await;
    }

    async fn accepted_popup() -> (Browser, Cdp, UnboundedReceiver<String>, String) {
        let (browser, cdp, mut out, tab) = agent_tab().await;
        browser.update(&tab, |t| t.popup_url = Some("https://example.org/".into()));
        browser.adopt_popup(&cdp, "page", "child", "paused");
        let mut resumed = false;
        while !resumed {
            let raw = tokio::time::timeout(Duration::from_secs(2), out.recv()).await;
            let cmd: Value = serde_json::from_str(&raw.unwrap().unwrap()).unwrap();
            assert_ne!(cmd["method"], "Fetch.enable", "refused an accepted popup");
            resumed = cmd["method"] == "Runtime.runIfWaitingForDebugger";
        }
        let popup = browser.list().tabs[1].id.clone();
        while out.try_recv().is_ok() {}
        (browser, cdp, out, popup)
    }

    #[tokio::test]
    async fn headless_popup_is_loading_without_a_frame_start() {
        let (browser, cdp, _out, popup) = accepted_popup().await;
        let state = browser.list();
        assert!(!state.tabs[0].loading);
        assert_eq!(state.tabs[1].url, "https://example.org/");
        assert!(state.tabs[1].agent_owned);
        assert!(
            state.tabs[1].loading,
            "a pending headless popup looked finished"
        );

        // A noopener popup can report only the end of the first load.
        let stopped = |frame: &str| {
            browser.handle(
                &cdp,
                &Event {
                    method: "Page.frameStoppedLoading".into(),
                    params: json!({"frameId":frame}),
                    session: Some("paused".into()),
                },
            );
        };
        stopped("subframe");
        assert!(browser.list().tabs[1].loading);
        stopped("child");
        assert!(!browser.list().tabs[1].loading);
        assert_eq!(browser.list().tabs[1].id, popup);
    }

    #[tokio::test]
    async fn headless_popup_crash_before_commit_ends_the_load() {
        let (browser, cdp, _out, popup) = accepted_popup().await;
        browser.handle(
            &cdp,
            &Event {
                method: "Inspector.targetCrashed".into(),
                params: json!({}),
                session: Some("paused".into()),
            },
        );
        let state = browser.list();
        assert!(!state.tabs[1].loading);
        assert!(state.tabs[1].error.is_some());
        assert!(!browser.tabs().tabs[&popup].popup_loading);
        assert!(state.tabs[0].error.is_none());
    }

    #[tokio::test]
    async fn accepted_popup_closes_with_its_tab() {
        let (browser, _cdp, mut out, popup) = accepted_popup().await;
        browser.close(&popup).await;
        let closed = command(out.try_recv().unwrap(), "Target.closeTarget");
        assert_eq!(closed["params"]["targetId"], "child");
    }

    /// A desktop page that a viewer has just clicked. Its page never answers.
    async fn clicked_desktop_tab() -> (
        Browser,
        Cdp,
        UnboundedReceiver<String>,
        String,
        tokio::sync::mpsc::Receiver<tuki_protocol::BrowserEvent>,
    ) {
        let browser = Browser::new(BrowserHost::Desktop);
        let (cdp, _, mut out) = browser.attach_desktop().await.unwrap();
        let opening = tokio::spawn({
            let browser = browser.clone();
            async move { browser.open(None, None).await }
        });
        let create = command(out.recv().await.unwrap(), "Tuki.createTab");
        cdp.receive(&json!({"id":create["id"],"result":{}}).to_string());
        let tab = opening.await.unwrap().unwrap();
        let (viewer, events) = tokio::sync::mpsc::channel(32);
        browser.bind_viewer(&tab, viewer, true);
        while out.try_recv().is_ok() {}
        (browser, cdp, out, tab, events)
    }

    fn desktop_event(browser: &Browser, cdp: &Cdp, method: &str, params: Value) {
        browser.handle(
            cdp,
            &Event {
                method: method.into(),
                params,
                session: None,
            },
        );
    }

    #[tokio::test]
    async fn desktop_popup_opens_before_its_site_responds() {
        let (browser, cdp, _out, tab, mut events) = clicked_desktop_tab().await;
        let child = uuid::Uuid::new_v4().to_string();
        desktop_event(
            &browser,
            &cdp,
            "Tuki.popup",
            json!({"tabId":tab,"childId":child,"frameId":"main","url":"https://example.org/slow"}),
        );
        let event = tokio::time::timeout(Duration::from_secs(2), events.recv()).await;
        assert_eq!(browser.list().tabs.len(), 2, "popup waited for its site");
        let Ok(Some(tuki_protocol::BrowserEvent::Popup { opener, tab: shown })) = event else {
            panic!("missing popup")
        };
        assert_eq!((opener, shown), (tab, child.clone()));
        assert_eq!(browser.list().tabs[1].url, "https://example.org/slow");
        // A hash change can arrive before the first frame event.
        browser.handle(
            &cdp,
            &Event {
                method: "Page.navigatedWithinDocument".into(),
                params: json!({"frameId":"main","url":"https://example.org/slow#next"}),
                session: Some(child),
            },
        );
        assert_eq!(browser.list().tabs[1].url, "https://example.org/slow#next");
    }

    #[tokio::test]
    async fn desktop_popup_closed_by_its_page_never_becomes_a_tab() {
        let (browser, cdp, mut out, tab, mut events) = clicked_desktop_tab().await;
        let child = uuid::Uuid::new_v4().to_string();
        desktop_event(
            &browser,
            &cdp,
            "Tuki.popup",
            json!({"tabId":tab,"childId":child,"frameId":"main","url":"https://example.org/"}),
        );
        desktop_event(&browser, &cdp, "Tuki.tabClosed", json!({"tabId":child}));
        let sent = tokio::time::timeout(Duration::from_secs(2), out.recv()).await;
        let sent: Value = serde_json::from_str(&sent.unwrap().unwrap()).unwrap();
        assert_eq!(browser.list().tabs.len(), 1, "closed popup became a tab");
        assert_eq!(sent["method"], "Tuki.closeTab");
        assert!(events.try_recv().is_err());
        assert!(browser.tabs().popups.is_empty());
    }

    #[tokio::test]
    async fn whatsapp_only_changes_the_headless_product_on_document_requests() {
        let (browser, cdp, mut out, tab) = headless_tab(None).await;
        let (viewer, _events) = tokio::sync::mpsc::channel(8);
        browser.bind_viewer(&tab, viewer, false);
        let fetch = command(out.try_recv().unwrap(), "Fetch.enable");
        assert!(
            fetch["params"]["patterns"]
                .as_array()
                .unwrap()
                .contains(&json!({"resourceType":"Document", "requestStage":"Request"}))
        );
        command(out.try_recv().unwrap(), "Security.enable");
        command(
            out.try_recv().unwrap(),
            "Security.setOverrideCertificateErrors",
        );
        browser.update(&tab, |t| t.frame = Some("main".into()));
        let mut resume = |params: &Value| {
            browser.handle(
                &cdp,
                &Event {
                    method: "Fetch.requestPaused".into(),
                    session: Some("session".into()),
                    params: params.clone(),
                },
            );
            let cmd = command(out.try_recv().unwrap(), "Fetch.continueRequest");
            assert_eq!(cmd["params"]["requestId"], "one");
            cmd["params"].get("headers").cloned()
        };
        let mut paused = json!({"frameId":"main","requestId":"one","resourceType":"Document","request":{
            "url":"https://web.whatsapp.com/", "headers":{
                "user-agent":"Mozilla/5.0 HeadlessChrome/159.0.8154.112 Safari/537.36",
                "Accept":"text/html"
            }
        }});
        let headers = resume(&paused).unwrap();
        let headers = headers.as_array().unwrap();
        assert_eq!(headers.len(), 2);
        assert!(headers.contains(
            &json!({"name":"user-agent","value":"Mozilla/5.0 Chrome/159.0.8154.112 Safari/537.36"})
        ));
        assert!(headers.contains(&json!({"name":"Accept","value":"text/html"})));
        for (field, value) in [
            ("frameId", json!("child")),
            ("resourceType", json!("Script")),
            ("responseStatusCode", json!(200)),
            ("responseErrorReason", json!("Failed")),
        ] {
            let mut other = paused.clone();
            other[field] = value;
            assert!(resume(&other).is_none());
        }
        for url in [
            "https://web.whatsapp.com.example.org/",
            "http://web.whatsapp.com/",
            "https://web.whatsapp.com:8443/",
            "https://web.whatsapp.com@example.org/",
        ] {
            paused["request"]["url"] = json!(url);
            assert!(resume(&paused).is_none());
        }
        paused["request"]["url"] = json!("https://web.whatsapp.com/");
        paused["request"]["headers"]["user-agent"] = json!("Mozilla/5.0 Chrome/156.0.0.0");
        assert!(resume(&paused).is_none());
    }

    #[tokio::test]
    async fn preview_warnings_are_scoped_redacted_and_reset_on_reload() {
        let (browser, cdp, _out, tab) = agent_tab().await;
        let event = |method: &str, params| {
            browser.handle(
                &cdp,
                &Event {
                    method: method.into(),
                    params,
                    session: Some("session".into()),
                },
            )
        };
        let exception = |description: &str| {
            event(
                "Runtime.exceptionThrown",
                json!({"exceptionDetails":{"exception":{"description":description}}}),
            )
        };
        let warning = || browser.list().tabs.remove(0).preview_warning;
        exception("private text");
        assert_eq!(warning(), None);
        browser.update(&tab, |t| t.kind = TabKind::Html);
        exception("TypeError: private text mentioning localStorage");
        assert_eq!(
            warning().as_deref(),
            Some("A script failed in this offline preview. Check the source or run the project.")
        );
        exception(
            "SecurityError: Failed to read the 'localStorage' property from 'Window': The document is sandboxed and lacks the 'allow-same-origin' flag.",
        );
        event(
            "Log.entryAdded",
            json!({"entry":{"source":"security","level":"error","text":"private url"}}),
        );
        assert_eq!(
            warning().as_deref(),
            Some("A script stopped because browser storage is blocked offline.")
        );
        event("Page.frameStartedLoading", json!({"frameId":"main"}));
        assert_eq!(warning(), None);
        event(
            "Log.entryAdded",
            json!({"entry":{"source":"security","level":"error","text":"private url"}}),
        );
        assert_eq!(
            warning().as_deref(),
            Some(
                "Offline preview blocked a resource. Linked files and network requests are unavailable."
            )
        );
    }

    #[tokio::test]
    async fn final_detach_retires_agent_storage_before_publishing_removal() {
        let (browser, cdp, mut out, _) = agent_tab().await;
        browser.handle(
            &cdp,
            &Event {
                method: "Target.detachedFromTarget".into(),
                params: json!({"sessionId":"session"}),
                session: None,
            },
        );
        assert!(browser.list().tabs.is_empty());
        // No yield between observing the new state and checking retirement.
        let dispose = command(out.try_recv().unwrap(), "Target.disposeBrowserContext");
        assert_eq!(dispose["params"]["browserContextId"], "first");
        let open = browser.open(None, Some("agent".into()));
        tokio::select! {
            _ = open => panic!("opened without a fresh context"),
            msg = out.recv() => { command(msg.unwrap(), "Target.createBrowserContext"); }
        }
    }

    #[tokio::test]
    async fn opening_tab_keeps_storage_until_cancellation() {
        let (browser, cdp, mut out, tab) = agent_tab().await;
        let opening = tokio::spawn({
            let browser = browser.clone();
            async move { browser.open(None, Some("agent".into())).await }
        });
        let create = command(out.recv().await.unwrap(), "Target.createTarget");
        assert_eq!(create["params"]["browserContextId"], "first");
        browser.close(&tab).await;
        command(out.try_recv().unwrap(), "Target.closeTarget");
        assert!(out.try_recv().is_err(), "disposed while opening");
        cdp.receive(&json!({"id":create["id"],"result":{"targetId":"second"}}).to_string());
        command(out.recv().await.unwrap(), "Target.attachToTarget");
        opening.abort();
        assert!(opening.await.unwrap_err().is_cancelled());
        let close = command(out.try_recv().unwrap(), "Target.closeTarget");
        assert_eq!(close["params"]["targetId"], "second");
        command(out.try_recv().unwrap(), "Target.disposeBrowserContext");
    }
}

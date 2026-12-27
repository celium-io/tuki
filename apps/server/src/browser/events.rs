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
            "Page.frameNavigated" => {
                let frame = &params["frame"];
                if frame.get("parentId").is_some() {
                    return;
                }
                let url = frame["url"].as_str().unwrap_or_default().to_owned();
                let id = self.on_session(session, |tab| {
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
                        if started {
                            tab.error = None;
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
            "Fetch.requestPaused" => self.serve_preview(cdp, session, params),
            "Inspector.targetCrashed" => {
                self.on_session(session, |tab| {
                    tab.pending_dialog = None;
                    tab.loading = false;
                    tab.error = Some("This tab stopped. Reload to try again.".into());
                });
            }
            "Target.detachedFromTarget" => {
                let gone = self
                    .tabs()
                    .by_session(text("sessionId"))
                    .map(|tab| tab.id.clone());
                if let Some(tab) = gone.and_then(|id| self.forget(&id)) {
                    let browser = self.clone();
                    tokio::spawn(async move { browser.release_context(tab.context).await });
                }
            }
            "Page.windowOpen" if self.0.kind == BrowserHost::Headless => {
                // Target creation precedes navigation and often reports an empty URL.
                let opener = session.and_then(|s| self.tabs().by_session(s).map(|t| t.id.clone()));
                if let Some(opener) = opener {
                    self.popup(&opener, text("url"));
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
            "Target.targetCreated" => {
                let info = &params["targetInfo"];
                let opener = info["openerId"].as_str();
                let Some(_) = opener.and_then(|o| {
                    let tabs = self.tabs();
                    tabs.tabs
                        .values()
                        .find(|t| t.target.as_deref() == Some(o))
                        .map(|t| t.id.clone())
                }) else {
                    return;
                };
                cdp.send(
                    None,
                    "Target.closeTarget",
                    json!({ "targetId": info["targetId"] }),
                );
            }
            // Desktop relay events.
            "Tuki.popup" => self.popup(text("tabId"), text("url")),
            "Tuki.tabClosed" => {
                self.forget(text("tabId"));
            }
            "Tuki.crashed" => self.update(text("tabId"), |tab| {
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

    /// Opens a page's popup as a tab of its own, like the desktop browser does.
    fn popup(&self, opener: &str, url: &str) {
        let Some(url) = web_url(url) else { return };
        let owner = {
            let tabs = self.tabs();
            match tabs.tabs.get(opener) {
                Some(tab) if tab.kind == TabKind::Web && tabs.tabs.len() < MAX_TABS => {
                    tab.owner.clone()
                }
                _ => return,
            }
        };
        let browser = self.clone();
        tokio::spawn(async move {
            if let Err(error) = browser.open(Some(&url), owner).await {
                tracing::debug!(%error, "popup blocked");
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

    /// Removes a tab whose page is already gone.
    pub(super) fn forget(&self, id: &str) -> Option<Tab> {
        let mut tabs = self.tabs();
        let tab = tabs.tabs.remove(id)?;
        tabs.order.retain(|t| t != id);
        tabs.watchers.remove(id);
        self.publish(&tabs);
        Some(tab)
    }
}

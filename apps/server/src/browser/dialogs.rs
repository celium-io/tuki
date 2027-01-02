//! The browser owns a single outstanding website question per tab. A second viewer
//! can answer it, but a late answer must never apply to the next question.
use super::*;
use tuki_protocol::{BrowserDialog, PageDialogKind};

const DIALOG_TIMEOUT: Duration = Duration::from_secs(60);

fn reply(host: BrowserHost, id: &str, mut params: Value) -> (&'static str, Value) {
    match host {
        BrowserHost::Headless => ("Page.handleJavaScriptDialog", params),
        BrowserHost::Desktop => {
            params["id"] = id.into();
            ("Tuki.answerDialog", params)
        }
    }
}

impl Browser {
    /// A beforeunload handler can still be waiting for a person when the
    /// normal CDP deadline expires. Keep the same request alive in that case.
    pub(super) async fn navigation_call(
        &self,
        cdp: &Cdp,
        session: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        cdp.call_with_grace(Some(session), method, params, || {
            if self
                .tabs()
                .by_session(session)
                .is_some_and(|tab| tab.pending_dialog.is_some() || tab.challenge.is_some())
            {
                DIALOG_TIMEOUT + Duration::from_secs(5)
            } else {
                Duration::ZERO
            }
        })
        .await
    }

    /// Only a viewer's close runs the site's unsaved-change check. Cleanup and
    /// revocation must be able to tear down a guest without asking the page.
    pub(super) async fn request_close(
        &self,
        id: &str,
        viewer: &documents::Viewer,
    ) -> Result<(), String> {
        let (check, question) = {
            let tabs = self.tabs();
            let Some(tab) = tabs.tabs.get(id) else {
                return Ok(());
            };
            (
                tab.kind == TabKind::Web && !tab.url.is_empty(),
                tab.pending_dialog.clone(),
            )
        };
        if !check {
            self.close(id).await;
            return Ok(());
        }
        if let Some(question) = question {
            if question.kind == PageDialogKind::BeforeUnload {
                return Err("Choose Stay or Leave in this tab first.".into());
            }
            self.answer_dialog(id, &question.id, false, String::new())
                .await?;
        }
        let (cdp, session) = self.session(id).await?;
        let method = match self.kind() {
            BrowserHost::Desktop => "Tuki.requestClose",
            BrowserHost::Headless => "Page.close",
        };
        // A fast close can beat the title refresh for Electron's first page.
        // Resolve that pending commit before the host destroys the document.
        let pending = self
            .tabs()
            .tabs
            .get(id)
            .filter(|tab| !tab.loading && tab.pending_visit())
            .map(|tab| tab.navigation);
        if let Some(navigation) = pending {
            let history = cdp
                .call(Some(&session), "Page.getNavigationHistory", json!({}))
                .await?;
            let mut tabs = self.tabs();
            let Some(tab) = tabs.tabs.get_mut(id) else {
                return Ok(());
            };
            if tab.navigation != navigation || tab.loading {
                return Err("The page changed before closing. Try again.".into());
            }
            if let Some(index) = history["currentIndex"].as_u64()
                && let Some(url) = history["entries"][index as usize]["url"].as_str()
            {
                tab.confirm_response(url);
            }
        }
        {
            let mut tabs = self.tabs();
            if let Some(tab) = tabs.tabs.get_mut(id)
                && tab.error.is_none()
                && !tab.loading
                && tab.challenge.is_none()
                && let Some(history) = &mut tab.history
            {
                history.closing = Some(viewer.clone());
            }
        }
        // Only the host's tab-closed event removes the tab. Stay leaves it intact.
        self.navigation_call(&cdp, &session, method, json!({}))
            .await
            .inspect_err(|_| {
                if let Some(history) = self
                    .tabs()
                    .tabs
                    .get_mut(id)
                    .and_then(|tab| tab.history.as_mut())
                {
                    history.closing = None;
                }
            })
            .map(drop)
    }

    pub(super) fn open_dialog(&self, cdp: &Cdp, session: &str, params: &Value) {
        let text = |key: &str| params[key].as_str().unwrap_or_default();
        let id = if self.kind() == BrowserHost::Desktop {
            text("id").to_owned()
        } else {
            uuid::Uuid::new_v4().to_string()
        };
        let mut tabs = self.tabs();
        let Some(tab) = tabs.by_session(session) else {
            return;
        };
        let armed = tab
            .dialog
            .take()
            .and_then(|answer| answer.respond(text("message")));
        let kind = serde_json::from_value::<PageDialogKind>(params["type"].clone());
        if armed.is_some()
            || kind.is_err()
            || tab.kind != TabKind::Web
            || tab.pending_dialog.is_some()
        {
            let (method, params) = reply(
                self.kind(),
                &id,
                armed.unwrap_or_else(|| json!({"accept":false,"promptText":""})),
            );
            cdp.send(Some(session), method, params);
            return;
        }
        let origin = reqwest::Url::parse(text("url"))
            .ok()
            .filter(|url| matches!(url.scheme(), "http" | "https"))
            .map(|url| url.origin().ascii_serialization())
            .unwrap_or_else(|| "Unknown website".into());
        tab.pending_dialog = Some(BrowserDialog {
            id: id.clone(),
            origin,
            kind: kind.expect("checked above"),
            message: text("message").chars().take(4096).collect(),
            default_prompt: text("defaultPrompt").chars().take(4096).collect(),
        });
        let tab_id = tab.id.clone();
        self.publish(&tabs);
        // Don't strand an unattended page. A timeout always keeps unsaved edits.
        let weak = Arc::downgrade(&self.0);
        tokio::spawn(async move {
            tokio::time::sleep(DIALOG_TIMEOUT).await;
            if let Some(inner) = weak.upgrade() {
                let _ = Browser(inner)
                    .answer_dialog(&tab_id, &id, false, String::new())
                    .await;
            }
        });
    }

    pub(super) async fn answer_dialog(
        &self,
        tab_id: &str,
        id: &str,
        accept: bool,
        prompt_text: String,
    ) -> Result<(), String> {
        if prompt_text.chars().count() > 4096 {
            return Err("Use at most 4096 characters.".into());
        }
        let (cdp, session) = self.session(tab_id).await?;
        {
            let mut tabs = self.tabs();
            let tab = tabs
                .tabs
                .get_mut(tab_id)
                .ok_or("This tab has been closed.")?;
            let pending = tab
                .pending_dialog
                .take_if(|dialog| dialog.id == id)
                .ok_or("This website message is no longer open.")?;
            if pending.kind == PageDialogKind::BeforeUnload && !accept {
                tab.invalidate_navigation();
                tab.loading = false;
            }
            self.publish(&tabs);
        }
        let (method, params) = reply(
            self.kind(),
            id,
            json!({"accept":accept,"promptText":prompt_text}),
        );
        cdp.call(Some(&session), method, params).await.map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::poll;
    use std::pin::pin;

    async fn open_tab() -> (
        Browser,
        Cdp,
        String,
        tokio::sync::mpsc::UnboundedReceiver<String>,
    ) {
        let browser = Browser::new(BrowserHost::Desktop);
        let (cdp, _, mut outgoing) = browser.attach_desktop().await.unwrap();
        let tab = {
            let mut open = pin!(browser.open(None, None));
            assert!(poll!(&mut open).is_pending());
            let create: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
            cdp.receive(&json!({"id": create["id"], "result": {}}).to_string());
            open.await.unwrap()
        };
        let enable: Value = serde_json::from_str(&outgoing.recv().await.unwrap()).unwrap();
        assert_eq!(enable["method"], "Page.enable");
        cdp.receive(&json!({"id": enable["id"], "result": {}}).to_string());
        (browser, cdp, tab, outgoing)
    }

    #[tokio::test]
    async fn an_unused_popup_click_expires_on_commit_or_disconnect() {
        let (browser, cdp, tab, _outgoing) = open_tab().await;
        let (viewer, receiver) = tokio::sync::mpsc::channel(1);
        browser.bind_viewer(&tab, viewer.clone(), true);
        let mut changes = browser.changes();
        cdp.receive(
            &json!({"sessionId":tab,"method":"Page.frameNavigated","params":{
                "frame":{"id":"main","url":"https://example.org/next"}
            }})
            .to_string(),
        );
        tokio::time::timeout(Duration::from_secs(2), changes.changed())
            .await
            .unwrap()
            .unwrap();
        let activation = browser.tabs().tabs[&tab]
            .gesture
            .as_ref()
            .map(|(at, _)| *at);
        assert_eq!(activation, None, "new document inherited a click");
        let full = viewer.try_reserve().unwrap();
        browser.bind_viewer(&tab, viewer.clone(), true);
        browser.update(&tab, |page| assert!(page.take_popup_viewer().is_none()));
        drop(full);
        browser.bind_viewer(&tab, viewer, true);
        drop(receiver);
        browser.update(&tab, |page| assert!(page.take_popup_viewer().is_none()));
    }

    #[tokio::test]
    async fn popup_click_does_not_take_the_pending_certificate_prompt() {
        use tuki_protocol::BrowserEvent;
        let (browser, cdp, tab, _outgoing) = open_tab().await;
        let (first, mut private) = tokio::sync::mpsc::channel(32);
        let (second, observer) = tokio::sync::mpsc::channel(32);
        let url = "https://localhost/pending";
        browser.navigate_for(&tab, url, Some(first)).await.unwrap();
        browser.bind_viewer(&tab, second.clone(), true);
        browser.update(&tab, |page| {
            assert!(
                page.take_popup_viewer()
                    .unwrap()
                    .viewer
                    .same_channel(&second)
            );
            assert!(page.take_popup_viewer().is_none());
        });
        browser.challenge(
            &cdp,
            &tab,
            &json!({"requestURL":url,"eventId":1,"errorType":"ERR_CERT_AUTHORITY_INVALID"}),
            true,
        );
        assert_eq!(
            (private.len(), observer.len()),
            (1, 0),
            "popup click took the pending certificate prompt"
        );
        assert!(matches!(
            private.try_recv(),
            Ok(BrowserEvent::Challenge {
                certificate: true,
                ..
            })
        ));
    }

    #[tokio::test]
    async fn website_challenge_belongs_to_one_viewer_and_cannot_be_replayed() {
        use tuki_protocol::BrowserEvent;
        let (browser, cdp, tab, mut outgoing) = open_tab().await;
        let (first, mut private) = tokio::sync::mpsc::channel(32);
        let (second, mut observer) = tokio::sync::mpsc::channel(32);
        browser.bind_viewer(&tab, first.clone(), false);
        while outgoing.try_recv().is_ok() {}
        browser.update(&tab, |t| t.frame = Some("main".into()));
        let params = json!({"frameId":"main","requestId":"one","resourceType":"Document","request":{"url":"https://example.org/"},"authChallenge":{"source":"Server","scheme":"basic","origin":"https://example.org"}});
        browser.response(&cdp, &tab, &params);
        assert!(
            outgoing
                .try_recv()
                .unwrap()
                .contains("Fetch.continueRequest")
        );
        let mut back = pin!(browser.history_step(&tab, -1, Some(second.clone())));
        assert!(poll!(&mut back).is_pending());
        let history: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        cdp.receive(
            &json!({"id": history["id"], "result": {"currentIndex":0, "entries":[]}}).to_string(),
        );
        assert!(back.await.is_err());
        assert!(
            browser.tabs().tabs[&tab]
                .viewer
                .as_ref()
                .unwrap()
                .same_channel(&first)
        );
        browser.bind_viewer(&tab, second.clone(), true);
        browser.challenge(&cdp, &tab, &params, false);
        let BrowserEvent::Challenge { challenge, .. } = private.try_recv().unwrap() else {
            panic!("missing challenge")
        };
        assert!(observer.try_recv().is_err());
        assert!(
            !serde_json::to_string(&browser.list())
                .unwrap()
                .contains(&challenge)
        );
        let answer = |viewer| {
            browser.answer_challenge(
                &tab,
                &challenge,
                viewer,
                false,
                String::new(),
                String::new(),
            )
        };
        assert_eq!(
            answer(&second).err().as_deref(),
            Some("This request is no longer available."),
            "second viewer answered a website challenge"
        );
        assert!(outgoing.try_recv().is_err());
        answer(&first).unwrap();
        assert!(outgoing.try_recv().unwrap().contains("CancelAuth"));
        browser.challenge(&cdp, &tab, &params, false);
        assert!(answer(&first).is_err());
        browser.disconnect_viewer(&first);
        assert!(outgoing.try_recv().unwrap().contains("CancelAuth"));
        // Stop cancels only the live request, and a late submit cannot revive it.
        while private.try_recv().is_ok() {}
        browser.challenge(&cdp, &tab, &params, false);
        let BrowserEvent::Challenge {
            challenge: pending, ..
        } = private.try_recv().unwrap()
        else {
            panic!("missing challenge")
        };
        let mut stop = pin!(browser.stop(&tab));
        assert!(poll!(&mut stop).is_pending());
        assert!(outgoing.try_recv().unwrap().contains("CancelAuth"));
        let stopped: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(stopped["method"], "Page.stopLoading");
        cdp.receive(&json!({"id": stopped["id"], "result": {}}).to_string());
        stop.await.unwrap();
        assert!(
            browser
                .answer_challenge(&tab, &pending, &first, true, String::new(), String::new())
                .is_err()
        );
        assert!(outgoing.try_recv().is_err());
        browser.challenge(&cdp, &tab, &params, false);
        assert!(
            outgoing.try_recv().unwrap().contains("CancelAuth"),
            "late 401 after Stop"
        );
        assert!(observer.try_recv().is_err());
        browser.response(&cdp, &tab, &params);
        assert!(
            outgoing
                .try_recv()
                .unwrap()
                .contains("Fetch.continueRequest")
        );
        browser.update(&tab, |t| t.owner = Some("agent".into()));
        browser.challenge(&cdp, &tab, &params, false);
        assert!(outgoing.try_recv().unwrap().contains("CancelAuth"));
    }

    #[tokio::test(start_paused = true)]
    async fn stay_after_the_cdp_deadline_keeps_edits_and_still_checks_before_closing() {
        let (browser, cdp, tab, mut outgoing) = open_tab().await;
        let original = "https://example.org/edit";
        browser.update(&tab, |page| page.url = original.into());
        browser
            .navigate(&tab, "https://example.org/next")
            .await
            .unwrap();
        let navigate: Value = serde_json::from_str(&outgoing.recv().await.unwrap()).unwrap();
        assert_eq!(navigate["method"], "Page.navigate");
        browser.open_dialog(
            &cdp,
            &tab,
            &json!({"id":"leave","type":"beforeunload","url":original}),
        );
        tokio::time::advance(Duration::from_secs(31)).await;
        tokio::task::yield_now().await;
        assert!(browser.list().tabs[0].error.is_none());
        let mut stay = pin!(browser.answer_dialog(&tab, "leave", false, String::new()));
        assert!(poll!(&mut stay).is_pending());
        let answer: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(answer["params"]["accept"], false);
        cdp.receive(&json!({"id":answer["id"],"result":{}}).to_string());
        stay.await.unwrap();
        assert!(browser.tabs().tabs[&tab].requested.is_none());
        cdp.receive(
            &json!({"id":navigate["id"],"error":{"message":"late navigation error"}}).to_string(),
        );
        tokio::task::yield_now().await;
        let state = browser.list();
        assert_eq!(state.tabs[0].url, original);
        assert!(state.tabs[0].error.is_none());
        assert!(!state.tabs[0].loading);
        // A load error is not evidence that the current document has no edits.
        browser.update(&tab, |page| page.error = Some("Unreachable".into()));
        let (viewer, _events) = tokio::sync::mpsc::channel(4);
        let mut close = pin!(browser.request_close(&tab, &viewer));
        assert!(poll!(&mut close).is_pending());
        let cmd: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(cmd["method"], "Tuki.requestClose");
        assert_eq!(browser.list().tabs[0].id, tab);
    }

    #[tokio::test]
    async fn stopping_a_queued_navigation_clears_the_loading_indicator() {
        let (browser, cdp, tab, mut outgoing) = open_tab().await;
        browser
            .navigate(&tab, "https://example.org/next")
            .await
            .unwrap();
        assert!(browser.list().tabs[0].loading);
        // Stop before the background navigation task sends Page.navigate.
        // Chromium won't emit a loading event for a page it never received.
        let mut stop = pin!(browser.stop(&tab));
        assert!(poll!(&mut stop).is_pending());
        let cmd: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(cmd["method"], "Page.stopLoading");
        cdp.receive(&json!({"id":cmd["id"],"result":{}}).to_string());
        stop.await.unwrap();
        tokio::task::yield_now().await;
        assert!(outgoing.try_recv().is_err());
        assert!(!browser.list().tabs[0].loading);
    }

    #[tokio::test]
    async fn only_one_viewer_can_answer_and_a_late_reply_cannot_answer_the_next_prompt() {
        let (browser, cdp, tab, mut outgoing) = open_tab().await;
        let request = |id: &str| {
            browser.open_dialog(
                &cdp,
                &tab,
                &json!({
                    "id": id, "url":"https://example.org/a?name=private", "type":"prompt",
                    "message":"Name?", "defaultPrompt":"Guest"
                }),
            )
        };
        request("first");
        let view = browser.list();
        let dialog = view.tabs[0].dialog.as_ref().unwrap();
        assert_eq!(dialog.origin, "https://example.org");
        assert_eq!(dialog.default_prompt, "Guest");
        let mut answer = pin!(browser.answer_dialog(&tab, "first", true, "Rowan".into()));
        assert!(poll!(&mut answer).is_pending());
        let sent: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(sent["method"], "Tuki.answerDialog");
        assert_eq!(sent["sessionId"], tab);
        assert_eq!(
            sent["params"],
            json!({"id":"first","accept":true,"promptText":"Rowan"})
        );
        assert!(
            browser
                .answer_dialog(&tab, "first", false, String::new())
                .await
                .is_err()
        );
        request("second");
        cdp.receive(&json!({"id": sent["id"], "result": {}}).to_string());
        answer.await.unwrap();
        assert!(
            browser
                .answer_dialog(&tab, "first", true, "late".into())
                .await
                .is_err()
        );
        assert!(
            browser
                .answer_dialog(&tab, "second", true, "x".repeat(4097))
                .await
                .is_err()
        );
        assert!(outgoing.try_recv().is_err());
        assert_eq!(browser.list().tabs[0].dialog.as_ref().unwrap().id, "second");
    }
}

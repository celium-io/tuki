//! Private receipts for user navigation. The shared tab list is never a visit log.
use super::*;
use documents::Viewer;
use tuki_protocol::BrowserEvent;

#[derive(Default)]
pub(super) struct History {
    pub requested: Option<Viewer>,
    redirect: Option<String>,
    response: Option<(Viewer, String)>,
    visited: Option<(Viewer, String)>,
    pub closing: Option<Viewer>,
}

fn address(input: &str) -> Option<String> {
    let mut url = reqwest::Url::parse(&web_url(input)?).ok()?;
    let path = url.path().to_ascii_lowercase();
    // Skip opaque paths, sign-in routes and temporary links entirely.
    if path.contains('%')
        || path.split('/').any(|part| {
            part.len() > 32
                || (part.len() >= 16 && part.bytes().any(|c| c.is_ascii_digit()))
                || part.contains(['=', ';', '@'])
                || [
                    "login",
                    "logout",
                    "sign-in",
                    "signin",
                    "auth",
                    "callback",
                    "token",
                    "password",
                    "verify",
                    "reset",
                    "invite",
                    "session",
                    "sso",
                    "saml",
                    "magic",
                    "confirm",
                    "recover",
                    "access",
                    "activate",
                    "challenge",
                    "sign_in",
                    "ticket",
                    "credential",
                    "pair",
                    "code",
                ]
                .iter()
                .any(|word| part.contains(word))
        })
        || url.query_pairs().any(|(key, _)| {
            matches!(
                key.to_ascii_lowercase().as_str(),
                "code"
                    | "state"
                    | "token"
                    | "access_token"
                    | "id_token"
                    | "signature"
                    | "key"
                    | "password"
            )
        })
        || url.fragment().is_some_and(|s| s.contains('='))
    {
        return None;
    }
    url.set_query(None);
    url.set_fragment(None);
    (url.as_str().len() <= 2048).then(|| url.into())
}

impl History {
    pub fn cancel(&mut self) {
        self.requested = None;
        self.redirect = None;
        self.response = None;
        self.closing = None;
    }

    fn visit(&mut self, tab: &str, viewer: Viewer, url: String) {
        let _ = viewer.try_send(BrowserEvent::History {
            tab: tab.to_owned(),
            url: url.clone(),
            closed: false,
        });
        self.visited = Some((viewer, url));
    }

    pub fn closed(self, tab: &str) {
        if let (Some(viewer), Some((origin, url))) = (self.closing, self.visited)
            && viewer.same_channel(&origin)
        {
            let _ = viewer.try_send(BrowserEvent::History {
                tab: tab.to_owned(),
                url,
                closed: true,
            });
        }
    }
}

impl Tab {
    fn recent_gesture(&self) -> Option<Viewer> {
        self.gesture
            .as_ref()
            .filter(|(at, _)| at.elapsed() < Duration::from_millis(1500))
            .map(|(_, viewer)| viewer.clone())
    }

    pub(super) fn visit_response(&mut self, params: &Value) {
        let gesture = self.recent_gesture();
        let Some(history) = &mut self.history else {
            return;
        };
        let request = &params["request"];
        let url = request["url"].as_str().unwrap_or_default();
        if params.get("responseStatusCode").is_none() {
            history.response = None;
            if let Some(previous) = params["redirectedRequestId"].as_str() {
                // A rejected hop breaks the chain, including during a fresh click.
                if history.redirect.take().as_deref() != Some(previous) {
                    history.requested = None;
                }
            } else {
                let requested = history.redirect.take().is_none()
                    && self
                        .requested
                        .as_deref()
                        .is_none_or(|expected| expected == url);
                history.requested = history.requested.take().filter(|_| requested).or(gesture);
            }
            if request["method"] != "GET" || address(url).is_none() {
                history.requested = None;
            }
        } else if let Some(doc) = &self.document_request
            && params["requestId"] == doc.id
            && let Some(viewer) = history.requested.take()
            && let Some(url) = address(url)
        {
            match params["responseStatusCode"].as_u64() {
                Some(200..=299) => history.response = Some((viewer, url)),
                Some(301 | 302 | 303 | 307 | 308) => {
                    history.redirect = Some(doc.id.clone());
                    history.requested = Some(viewer);
                }
                _ => {}
            }
        }
    }

    pub(super) fn pending_visit(&self) -> bool {
        self.history
            .as_ref()
            .is_some_and(|history| history.response.is_some())
    }

    pub(super) fn confirm_response(&mut self, url: &str) {
        if self.pending_visit() {
            self.commit_visit(url);
        }
    }

    pub(super) fn commit_visit(&mut self, url: &str) {
        let Some(history) = &mut self.history else {
            return;
        };
        history.visited = None;
        if let Some((viewer, expected)) = history.response.take()
            && address(url).as_ref() == Some(&expected)
        {
            history.visit(&self.id, viewer, expected);
        }
        history.cancel();
    }

    pub(super) fn same_document_visit(&mut self, url: &str) {
        let gesture = self.recent_gesture();
        let Some(history) = &mut self.history else {
            return;
        };
        let safe = address(url);
        if let Some(viewer) = history.requested.take().or(gesture)
            && let Some(url) = safe.as_ref()
        {
            history.visit(&self.id, viewer, url.clone());
        } else if history.visited.as_ref().map(|(_, url)| url) != safe.as_ref() {
            history.visited = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_stable_web_addresses() {
        assert_eq!(
            address("https://example.org/map?filter=blue#top").as_deref(),
            Some("https://example.org/map")
        );
        for path in [
            "/oauth/callback",
            "/confirm/sample",
            "/recover/example",
            "/magic/demo",
            "/12345678-example-6789",
            "/?code=private",
            "/#access_token=private",
            "/reset/temporary",
            "/%61uth",
            "/signin",
        ] {
            assert!(address(&format!("https://example.org{path}")).is_none());
        }
        for url in ["https://user@example.org", "file:///demo", "about:blank"] {
            assert!(address(url).is_none());
        }
    }

    #[test]
    fn only_the_visiting_viewer_can_recover_a_confirmed_close() {
        let (viewer, mut events) = tokio::sync::mpsc::channel(8);
        let (other, mut unrelated) = tokio::sync::mpsc::channel(8);
        for closing in [None, Some(other), Some(viewer.clone())] {
            let mut history = History::default();
            history.visit("page", viewer.clone(), "https://example.org/".into());
            history.closing = closing;
            assert_eq!(
                serde_json::to_value(events.try_recv().unwrap()).unwrap(),
                json!({"type":"history","tab":"page","closed":false,"url":"https://example.org/"})
            );
            history.closed("page");
        }
        assert!(matches!(
            events.try_recv(),
            Ok(BrowserEvent::History { closed: true, .. })
        ));
        assert!(events.try_recv().is_err());
        assert!(unrelated.try_recv().is_err());
    }
}

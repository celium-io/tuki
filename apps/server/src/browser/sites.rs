use super::*;
use crate::runtime::agent_tools::{Session, sites::Permit};
use tuki_protocol::SiteOperation;

#[derive(Default)]
pub(super) struct Visits {
    pub(super) agent: Option<Session>,
    permits: HashMap<String, Permit>,
    review: Arc<tokio::sync::Mutex<()>>,
    pub(super) pending: usize,
    denied: bool,
}

fn destination(url: &str) -> Option<(String, bool)> {
    let parsed = reqwest::Url::parse(&web_url(url)?).ok()?;
    let host = parsed.host_str()?.trim_matches(['[', ']']);
    let local = host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    Some((parsed.origin().ascii_serialization(), local))
}

impl Browser {
    pub(crate) fn retire_web_tabs(&self, owner: &str) {
        let mut tabs = self.tabs();
        for tab in tabs.tabs.values_mut() {
            if tab.owner.as_deref() == Some(owner) && tab.kind == TabKind::Web {
                tab.sites.denied = true;
                tab.sites.agent = None;
                tab.sites.permits.clear();
                tab.diagnostics = None;
            }
        }
        self.publish(&tabs);
    }
    pub(crate) async fn navigate_agent(&self, id: &str, url: &str) -> Result<(), String> {
        let mut changes = self.changes();
        self.navigate(id, url).await?;
        let wait = async {
            loop {
                {
                    let tabs = self.tabs();
                    let tab = tabs.tabs.get(id).ok_or("Tab closed.")?;
                    if tab.sites.denied {
                        return Err("Site access was declined or expired.".into());
                    }
                    if !tab.loading && tab.sites.pending == 0 {
                        return tab.error.clone().map_or(Ok(()), Err);
                    }
                }
                changes
                    .changed()
                    .await
                    .map_err(|_| "Browser disconnected.")?;
            }
        };
        tokio::time::timeout(Duration::from_secs(90), wait)
            .await
            .map_err(|_| "The browser did not finish navigating.")?
    }

    pub(super) async fn authorize_upload(
        &self,
        id: &str,
    ) -> Result<(String, Option<(Session, Permit)>), String> {
        let (agent, origin, local, navigation) = {
            let tabs = self.tabs();
            let tab = tabs.tabs.get(id).ok_or("Tab closed.")?;
            let (origin, local) = destination(&tab.url).ok_or("Open a web page first.")?;
            (tab.sites.agent.clone(), origin, local, tab.navigation)
        };
        if let Some(agent) = agent {
            let permit = agent
                .ask_site(origin.clone(), SiteOperation::Upload)
                .await?;
            self.check_visits(id).await?;
            if self
                .tabs()
                .tabs
                .get(id)
                .is_none_or(|t| t.navigation != navigation)
            {
                return Err("The upload destination changed.".into());
            }
            return Ok((origin, Some((agent, permit))));
        } else if !local {
            return Err("No browser session.".into());
        }
        Ok((origin, None))
    }
    pub(crate) fn bind_agent(&self, id: &str, agent: Option<Session>) {
        if let Some(tab) = self.tabs().tabs.get_mut(id) {
            tab.sites.agent = agent;
        }
    }

    // Hold document requests, including each redirect and frame, before they
    // leave Chromium. An unbound engine can only visit loopback test pages.
    pub(super) fn intercept_visit(&self, cdp: &Cdp, session: &str, params: &Value) -> bool {
        let mut tabs = self.tabs();
        let Some(tab) = tabs.by_session(session) else {
            return false;
        };
        if tab.owner.is_none() || tab.kind != TabKind::Web {
            return false;
        }
        let request = params["requestId"].clone();
        let deny = || {
            cdp.send(
                Some(session),
                "Fetch.failRequest",
                json!({"requestId":request,"errorReason":"BlockedByClient"}),
            )
        };
        let Some((origin, local)) = params["request"]["url"].as_str().and_then(destination) else {
            deny();
            return true;
        };
        if tab.sites.denied {
            deny();
            return true;
        }
        if local {
            cdp.send(
                Some(session),
                "Fetch.continueRequest",
                json!({"requestId":request}),
            );
            return true;
        }
        let Some(agent) = tab.sites.agent.clone() else {
            deny();
            return true;
        };
        if tab.sites.pending >= 8 || tab.sites.permits.len() >= 64 {
            deny();
            return true;
        }
        tab.sites.pending += 1;
        let review = tab.sites.review.clone();
        let navigation = tab.navigation;
        let browser = self.clone();
        let cdp = cdp.clone();
        let session = session.to_owned();
        tokio::spawn(async move {
            let _review = review.lock().await;
            let existing = {
                let mut tabs = browser.tabs();
                let Some(tab) = tabs.by_session(&session) else {
                    return;
                };
                (tab.navigation == navigation && !tab.sites.denied)
                    .then(|| tab.sites.permits.get(&origin).cloned())
            };
            let permit = match existing {
                Some(Some(permit)) if agent.still_allowed(&permit).await => Ok(permit),
                Some(None) => agent.ask_site(origin.clone(), SiteOperation::Visit).await,
                _ => Err("The site approval expired.".into()),
            };
            let mut tabs = browser.tabs();
            let Some(tab) = tabs.by_session(&session) else {
                return;
            };
            tab.sites.pending -= 1;
            if let Ok(permit) = permit
                && !tab.sites.denied
                && tab.navigation == navigation
            {
                tab.sites.permits.insert(origin, permit);
                cdp.send(
                    Some(&session),
                    "Fetch.continueRequest",
                    json!({"requestId":request}),
                );
            } else {
                tab.sites.denied = true;
                cdp.send(
                    Some(&session),
                    "Fetch.failRequest",
                    json!({"requestId":request,"errorReason":"BlockedByClient"}),
                );
            }
            browser.publish(&tabs);
        });
        true
    }

    pub(crate) async fn check_visits(&self, id: &str) -> Result<(), String> {
        let (agent, permits) = {
            let tabs = self.tabs();
            let tab = tabs.tabs.get(id).ok_or("Tab closed.")?;
            if tab.sites.denied {
                return Err("Site access declined. Close the tab before continuing.".into());
            }
            if tab.sites.pending != 0 {
                return Err("A site needs review.".into());
            }
            if tab.sites.permits.is_empty() {
                return Ok(());
            }
            (
                tab.sites.agent.clone().ok_or("Browser session ended.")?,
                tab.sites.permits.clone(),
            )
        };
        for permit in permits.values() {
            if !agent.still_allowed(permit).await {
                return Err(
                    "Site access expired or was revoked. Open a new tab to ask again.".into(),
                );
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_origins_only() {
        for host in ["127.0.0.1", "[::1]", "localhost"] {
            assert!(destination(&format!("http://{host}:8000")).unwrap().1);
        }
        assert_eq!(
            destination("https://LOCALHOST.example.org:8443/a?key=test#hash"),
            Some(("https://localhost.example.org:8443".into(), false))
        );
        assert!(!destination("http://192.168.1.1/").unwrap().1);
        assert!(destination("https://user@example.org/").is_none());
        assert!(destination("file:///example").is_none());
    }
}

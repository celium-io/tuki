//! Top-level website responses. Credentials only travel from the initiating
//! socket to Chromium. They never enter tab state or website dialogs.
use super::*;
use tuki_protocol::BrowserEvent;

pub(super) type Viewer = tokio::sync::mpsc::Sender<BrowserEvent>;
const MAX_PDF: usize = 12 * 1024 * 1024;

pub(super) struct DocumentRequest {
    id: String,
    viewer: Viewer,
}

pub(super) struct Pdf {
    pub id: String,
    pub url: String,
    pub pending: bool,
    data: String,
}

pub(super) struct Challenge {
    close: tokio::sync::mpsc::OwnedPermit<BrowserEvent>,
    id: String,
    viewer: Viewer,
    request: Value,
    certificate: bool,
}

impl Challenge {
    pub(super) fn finish(
        self,
        cdp: &Cdp,
        session: &str,
        accept: bool,
        username: String,
        password: String,
    ) {
        self.close
            .send(BrowserEvent::ChallengeClosed { challenge: self.id });
        respond(
            cdp,
            session,
            self.request,
            self.certificate,
            accept,
            username,
            password,
        );
    }
}

fn respond(
    cdp: &Cdp,
    session: &str,
    request: Value,
    certificate: bool,
    accept: bool,
    username: String,
    password: String,
) {
    if let Some(token) = request.get("popup") {
        cdp.send(
            Some(session),
            "Tuki.answerPopupLogin",
            json!({
                "request": token, "accept": accept, "username":username, "password":password
            }),
        );
    } else if certificate {
        cdp.send(
            Some(session),
            "Security.handleCertificateError",
            json!({"eventId":request,"action":if accept {"continue"}else{"cancel"}}),
        );
    } else {
        let response = if accept {
            json!({"response":"ProvideCredentials","username":username,"password":password})
        } else {
            json!({"response":"CancelAuth"})
        };
        cdp.send(
            Some(session),
            "Fetch.continueWithAuth",
            json!({"requestId":request,"authChallengeResponse":response}),
        );
    }
}

fn eligible_origin(url: &str, certificate: bool) -> Option<String> {
    let parsed = reqwest::Url::parse(&web_url(url)?).ok()?;
    let host = parsed.host_str()?.trim_matches(['[', ']']);
    let local = host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if certificate && (!local || parsed.scheme() != "https")
        || (!local && parsed.scheme() != "https")
    {
        return None;
    }
    Some(parsed.origin().ascii_serialization())
}

// WhatsApp rejects HeadlessChrome even on supported builds. Change only the
// product name on this document request, never the version or the tab defaults.
fn whatsapp_headers(params: &Value) -> Option<Value> {
    if params["resourceType"] != "Document"
        || params.get("responseStatusCode").is_some()
        || params.get("responseErrorReason").is_some()
    {
        return None;
    }
    let request = &params["request"];
    let url = reqwest::Url::parse(request["url"].as_str()?).ok()?;
    if url.scheme() != "https" || url.host_str() != Some("web.whatsapp.com") || url.port().is_some()
    {
        return None;
    }
    let headers = request["headers"].as_object()?;
    let (key, agent) = headers
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("user-agent"))?;
    let (before, after) = agent.as_str()?.split_once(" HeadlessChrome/")?;
    let agent = format!("{before} Chrome/{after}");
    Some(Value::Array(
        headers
            .iter()
            .map(|(name, value)| {
                if name == key {
                    json!({"name":name,"value":agent})
                } else {
                    json!({"name":name,"value":value})
                }
            })
            .collect(),
    ))
}

impl Browser {
    pub(super) fn bind_viewer(&self, id: &str, viewer: Viewer, gesture: bool) {
        let Some(cdp) = self.cdp_now() else { return };
        let mut tabs = self.tabs();
        let Some(tab) = tabs.tabs.get_mut(id) else {
            return;
        };
        if tab.owner.is_some() || tab.kind != TabKind::Web || tab.challenge.is_some() {
            return;
        }
        if tab.viewer.is_none() {
            cdp.send(
                Some(&tab.session),
                "Fetch.enable",
                json!({
                    "handleAuthRequests": true,
                    "patterns": [
                        {"resourceType": "Document", "requestStage": "Request"},
                        {"resourceType": "Document", "requestStage": "Response"}
                    ]
                }),
            );
            cdp.send(Some(&tab.session), "Security.enable", json!({}));
            cdp.send(
                Some(&tab.session),
                "Security.setOverrideCertificateErrors",
                json!({"override":true}),
            );
        }
        if gesture {
            tab.record_gesture(viewer);
        } else if tab.requested.is_none() {
            tab.viewer = Some(viewer);
            tab.gesture = None;
        }
    }

    pub(super) fn disconnect_viewer(&self, viewer: &Viewer) {
        let Some(cdp) = self.cdp_now() else { return };
        for tab in self.tabs().tabs.values_mut() {
            if tab
                .challenge
                .as_ref()
                .is_some_and(|c| c.viewer.same_channel(viewer))
                && let Some(c) = tab.challenge.take()
            {
                c.finish(&cdp, &tab.session, false, String::new(), String::new());
            }
        }
    }

    pub(super) fn answer_challenge(
        &self,
        id: &str,
        challenge: &str,
        viewer: &Viewer,
        accept: bool,
        username: String,
        password: String,
    ) -> Result<(), String> {
        let cdp = self.cdp_now().ok_or("Browser disconnected.")?;
        let mut tabs = self.tabs();
        let tab = tabs.tabs.get_mut(id).ok_or("Tab closed.")?;
        if tab.owner.is_some()
            || !tab
                .challenge
                .as_ref()
                .is_some_and(|c| c.id == challenge && c.viewer.same_channel(viewer))
        {
            return Err("This request is no longer available.".into());
        }
        let c = tab.challenge.take().unwrap();
        if c.certificate && !accept {
            tab.error = Some("The local certificate was not trusted.".into());
            tab.loading = false;
            tab.requested = None;
        }
        c.finish(
            &cdp,
            &tab.session,
            accept && username.len() <= 1024 && password.len() <= 4096,
            username,
            password,
        );
        self.publish(&tabs);
        Ok(())
    }

    pub(super) fn challenge(&self, cdp: &Cdp, session: &str, params: &Value, certificate: bool) {
        let popup = self.kind() == BrowserHost::Desktop && params["request"].is_string();
        let url = if popup {
            &params["url"]
        } else if certificate {
            &params["requestURL"]
        } else {
            &params["request"]["url"]
        };
        let request = if popup {
            json!({"popup":params["request"]})
        } else {
            params[if certificate { "eventId" } else { "requestId" }].clone()
        };
        let auth = &params["authChallenge"];
        let url = url.as_str().unwrap_or_default();
        let eligible = if popup {
            true
        } else if certificate {
            params["errorType"] == "ERR_CERT_AUTHORITY_INVALID"
        } else {
            params["resourceType"] == "Document"
                && auth["source"] == "Server"
                && auth["scheme"] == "basic"
        };
        let mut tabs = self.tabs();
        if eligible
            && let Some(origin) = eligible_origin(url, certificate)
            && let Some(tab) = tabs.by_session(session)
            && tab.owner.is_none()
            && tab.kind == TabKind::Web
            && tab.challenge.is_none()
            && let Some(viewer) = (if popup {
                tab.popup_viewer
                    .clone()
                    .filter(|_| tab.url == url && tab.navigation == 0)
            } else if certificate {
                tab.viewer
                    .clone()
                    .filter(|_| tab.requested.as_deref() == Some(url))
            } else {
                // A delayed 401 belongs to the original request, even if another
                // viewer has since clicked or typed in the shared tab.
                tab.document_request
                    .as_ref()
                    .filter(|doc| {
                        request == doc.id
                            && tab.frame.as_ref().is_none_or(|f| params["frameId"] == *f)
                    })
                    .map(|doc| doc.viewer.clone())
            })
            // A prompt must have room for its dismissal too. Otherwise decline it.
            && let Ok(close) = viewer.clone().try_reserve_owned()
            && let Ok(prompt) = viewer.clone().try_reserve_owned()
        {
            let id = uuid::Uuid::new_v4().to_string();
            prompt.send(BrowserEvent::Challenge {
                tab: tab.id.clone(),
                challenge: id.clone(),
                origin,
                certificate,
            });
            tab.challenge = Some(Challenge {
                close,
                id: id.clone(),
                request,
                certificate,
                viewer: viewer.clone(),
            });
            let weak = Arc::downgrade(&self.0);
            let tab_id = tab.id.clone();
            // Wake a viewport wait even though private prompts do not change shared state.
            self.0.changes.send_modify(|_| {});
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(60)).await;
                if let Some(inner) = weak.upgrade() {
                    let _ = Browser(inner).answer_challenge(
                        &tab_id,
                        &id,
                        &viewer,
                        false,
                        String::new(),
                        String::new(),
                    );
                }
            });
        } else {
            respond(
                cdp,
                session,
                request,
                certificate,
                false,
                String::new(),
                String::new(),
            );
        }
    }

    pub(super) fn read_pdf(&self, id: &str, document: &str) -> Result<String, String> {
        self.tabs()
            .tabs
            .get(id)
            .and_then(|t| t.pdf.as_ref())
            .filter(|pdf| !pdf.pending && pdf.id == document)
            .map(|pdf| pdf.data.clone())
            .ok_or_else(|| "The document changed.".into())
    }

    pub(super) fn response(&self, cdp: &Cdp, session: &str, params: &Value) {
        let main = {
            let mut tabs = self.tabs();
            let Some(tab) = tabs.by_session(session) else {
                return;
            };
            let main = tab
                .frame
                .as_ref()
                .map_or(tab.requested.is_some(), |id| params["frameId"] == *id);
            if main && params.get("responseStatusCode").is_none() {
                if tab.frame.is_none() {
                    tab.frame = params["frameId"].as_str().map(String::from);
                }
                tab.document_request =
                    params["requestId"]
                        .as_str()
                        .zip(tab.viewer.clone())
                        .map(|(id, viewer)| DocumentRequest {
                            id: id.to_owned(),
                            viewer,
                        });
            }
            main
        };
        let headers = params["responseHeaders"].as_array();
        let header = |name: &str| {
            headers
                .and_then(|h| {
                    h.iter().find(|v| {
                        v["name"]
                            .as_str()
                            .is_some_and(|s| s.eq_ignore_ascii_case(name))
                    })
                })
                .and_then(|v| v["value"].as_str())
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase()
        };
        let request = params["requestId"].clone();
        let url = params["request"]["url"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        if !main
            || params["responseStatusCode"] != 200
            || header("content-type")
                .split(';')
                .next()
                .unwrap_or_default()
                .trim()
                != "application/pdf"
            || header("content-disposition").starts_with("attachment")
            || web_url(&url).is_none()
        {
            let mut resume = json!({"requestId":request});
            if main
                && self.kind() == BrowserHost::Headless
                && let Some(headers) = whatsapp_headers(params)
            {
                resume["headers"] = headers;
            }
            cdp.send(Some(session), "Fetch.continueRequest", resume);
            return;
        }
        let browser = self.clone();
        let cdp = cdp.clone();
        let session = session.to_owned();
        tokio::spawn(async move {
            let result = read_body(&cdp, &session, &request).await;
            let mut tabs = browser.tabs();
            let Some(tab) = tabs.by_session(&session) else {
                return;
            };
            if tab
                .document_request
                .as_ref()
                .is_none_or(|doc| request != doc.id)
            {
                cdp.send(
                    Some(&session),
                    "Fetch.failRequest",
                    json!({"requestId":request,"errorReason":"Aborted"}),
                );
                return;
            }
            let Ok(data) = result else {
                tab.pdf = None;
                tab.url = url;
                tab.document_request = None;
                tab.error = Some("Could not read PDF. Open a document up to 12 MiB.".into());
                tab.requested = None;
                tab.loading = false;
                browser.publish(&tabs);
                cdp.send(
                    Some(&session),
                    "Fetch.failRequest",
                    json!({"requestId":request,"errorReason":"Aborted"}),
                );
                return;
            };
            tab.pdf = Some(Pdf {
                id: uuid::Uuid::new_v4().to_string(),
                url,
                pending: true,
                data,
            });
            cdp.send(
                Some(&session),
                "Fetch.fulfillRequest",
                json!({
                    "requestId": request, "responseCode": 200,
                    "responseHeaders": [
                        {"name":"Content-Type", "value":"text/html"},
                        {"name":"Content-Security-Policy", "value":"default-src 'none'; sandbox"},
                        {"name":"Cache-Control", "value":"no-store"}
                    ],
                    "body": BASE64_STANDARD.encode("<title>PDF</title>")
                }),
            );
        });
    }
}

async fn read_body(cdp: &Cdp, session: &str, request: &Value) -> Result<String, String> {
    let session = Some(session);
    let stream = cdp
        .call(
            session,
            "Fetch.takeResponseBodyAsStream",
            json!({"requestId":request}),
        )
        .await?;
    let handle = stream["stream"].as_str().ok_or("No PDF stream")?;
    let result = async {
        let mut data = Vec::new();
        loop {
            let read = cdp
                .call(session, "IO.read", json!({"handle":handle,"size":131072}))
                .await?;
            let chunk = read["data"].as_str().ok_or("No PDF data")?;
            if read["base64Encoded"] == true {
                BASE64_STANDARD
                    .decode_vec(chunk, &mut data)
                    .map_err(|_| "Invalid data")?;
            } else {
                data.extend_from_slice(chunk.as_bytes());
            }
            if data.len() > MAX_PDF {
                return Err("PDF too large".into());
            }
            if read["eof"] == true {
                return Ok(BASE64_STANDARD.encode(data));
            }
        }
    }
    .await;
    cdp.send(session, "IO.close", json!({"handle":handle}));
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn limits_website_challenges() {
        for host in ["localhost", "127.0.0.2", "[::1]"] {
            assert!(eligible_origin(&format!("https://{host}:8443/"), true).is_some());
            assert!(eligible_origin(&format!("http://{host}/"), false).is_some());
        }
        for host in [
            "localhost.example.org",
            "192.168.1.1",
            "example.org",
            "localhost@example.org",
        ] {
            assert_eq!(
                eligible_origin(&format!("https://{host}/"), true),
                None,
                "non-local certificate exception"
            );
            assert_eq!(eligible_origin(&format!("http://{host}/"), false), None);
        }
    }
}

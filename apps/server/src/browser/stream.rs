use super::*;

impl Browser {
    // Chromium temporarily changes emulation for a clipped screenshot and
    // restores the old metrics when it finishes. Only this tab needs to wait.
    async fn lock_viewport(&self, id: &str) -> Result<tokio::sync::OwnedMutexGuard<()>, String> {
        let lock = self
            .tabs()
            .tabs
            .get(id)
            .ok_or("This tab has been closed.")?
            .viewport_lock
            .clone();
        Ok(lock.lock_owned().await)
    }

    /// Returns a base64 PNG of the tab's visible area.
    pub async fn screenshot(&self, id: &str) -> Result<String, String> {
        self.capture(id, "png").await
    }

    pub(super) async fn capture(&self, id: &str, format: &str) -> Result<String, String> {
        let _viewport = self.lock_viewport(id).await?;
        let (cdp, session) = self.session(id).await?;
        let capture = async {
            let metrics = cdp
                .call(Some(&session), "Page.getLayoutMetrics", json!({}))
                .await?;
            let viewport = &metrics["cssVisualViewport"];
            let scale = if format == "webp" {
                let width = viewport["clientWidth"]
                    .as_f64()
                    .ok_or("Missing viewport width")?;
                let height = viewport["clientHeight"]
                    .as_f64()
                    .ok_or("Missing viewport height")?;
                (1280. / width).min(720. / height).min(1.)
            } else {
                1.
            };
            // A clip with captureBeyondViewport also works for hidden desktop views,
            // which have no compositor surface to copy.
            let result = cdp
                .call(
                    Some(&session),
                    "Page.captureScreenshot",
                    json!({
                        "format": format,
                        "captureBeyondViewport": true,
                        "clip": {
                            "x": viewport["pageX"], "y": viewport["pageY"],
                            "width": viewport["clientWidth"], "height": viewport["clientHeight"],
                            "scale": scale,
                        },
                    }),
                )
                .await?;
            result["data"]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| "No image".to_owned())
        };
        tokio::time::timeout(Duration::from_secs(10), capture)
            .await
            .unwrap_or_else(|_| Err("Timed out".into()))
            .map_err(|error| format!("Could not capture this tab: {error}"))
    }

    pub(super) async fn comparison(&self, id: &str) -> Result<tuki_protocol::BrowserShot, String> {
        use sha2::{Digest, Sha256};
        let _viewport = self.lock_viewport(id).await?;
        let (cdp, session) = self.session(id).await?;
        let capture = async {
            let before = comparison_view(&cdp, &session).await?;
            // A clipped capture changes Chromium emulation and can hide the
            // scrollbar, changing the measured viewport even on a still page.
            let mut image = cdp
                .call(
                    Some(&session),
                    "Page.captureScreenshot",
                    json!({"format":"png", "captureBeyondViewport":false}),
                )
                .await?;
            let Value::String(data) = image["data"].take() else {
                return Err("Missing screenshot.".into());
            };
            if data.is_empty() || data.len() > 12 * 1024 * 1024 {
                return Err("Try a smaller screenshot.".into());
            }
            if before != comparison_view(&cdp, &session).await? {
                return Err("The page moved during capture.".into());
            }
            // A reload of the same URL between captures is useful. A different
            // loader *during* either capture makes its pixels unreliable.
            let tabs = self.tabs();
            let tab = tabs.tabs.get(id).ok_or("This tab has been closed.")?;
            if tab.loading || tab.error.is_some() || tab.session != session {
                return Err("Wait for the page to finish loading.".into());
            }
            let key = json!([id, before.url, before.viewport, before.layout, tab.mobile]);
            let view = BASE64_STANDARD.encode(Sha256::digest(key.to_string()));
            Ok(tuki_protocol::BrowserShot { data, view })
        };
        tokio::time::timeout(Duration::from_secs(10), capture)
            .await
            .map_err(|_| "Capture timed out.")?
    }

    /// Sends viewers a snapshot of a tab, unless the screencast has drawn it since.
    pub(super) async fn first_frame(self, id: String) {
        let Ok(_viewport) = self.lock_viewport(&id).await else {
            return;
        };
        let Ok((cdp, session)) = self.session(&id).await else {
            return;
        };
        let seen = self.tabs().tabs.get(&id).map(|tab| tab.frames);
        let capture = async {
            let metrics = cdp
                .call(Some(&session), "Page.getLayoutMetrics", json!({}))
                .await?;
            let viewport = &metrics["cssVisualViewport"];
            let shot = cdp
                .call(
                    Some(&session),
                    "Page.captureScreenshot",
                    json!({
                        "format": "jpeg",
                        "quality": 70,
                        "captureBeyondViewport": true,
                        "clip": {
                            "x": viewport["pageX"], "y": viewport["pageY"],
                            "width": viewport["clientWidth"], "height": viewport["clientHeight"],
                            "scale": 1,
                        },
                    }),
                )
                .await?;
            let jpeg = BASE64_STANDARD
                .decode(shot["data"].as_str().unwrap_or_default())
                .map_err(|e| e.to_string())?;
            Ok::<_, String>(frame(
                &id,
                &viewport["clientWidth"],
                &viewport["clientHeight"],
                &jpeg,
            ))
        };
        let Ok(Ok(Some(frame))) = tokio::time::timeout(Duration::from_secs(10), capture).await
        else {
            return;
        };
        if self.tabs().tabs.get(&id).map(|tab| tab.frames) == seen {
            let _ = self.0.frames.send(frame);
        }
    }

    /// Starts or stops the screencast as the first viewer arrives or the last leaves.
    pub fn watch(&self, id: &str, delta: isize) {
        let (count, session) = {
            let mut tabs = self.tabs();
            let Some(session) = tabs.tabs.get(id).map(|tab| tab.session.clone()) else {
                return;
            };
            let count = tabs.watchers.entry(id.to_owned()).or_default();
            *count = count.saturating_add_signed(delta);
            (*count, session)
        };
        let Some(cdp) = self.cdp_now() else { return };
        if delta > 0 {
            // Chromium only streams repaints, so a still page would never show up.
            tokio::spawn(self.clone().first_frame(id.to_owned()));
        }
        // A scripted button can invoke a hidden file input. Block the chooser
        // at the browser boundary for the lifetime of the stream.
        if matches!((count, delta > 0), (1, true) | (0, false)) {
            cdp.send(
                Some(&session),
                "Page.setInterceptFileChooserDialog",
                json!({"enabled":count > 0}),
            );
        }
        match (count, delta > 0) {
            (1, true) => start_screencast(&cdp, &session),
            (0, false) => cdp.send(Some(&session), "Page.stopScreencast", json!({})),
            _ => {}
        }
    }

    /// Native views keep their own size while visible. The desktop relay checks again when applying.
    pub async fn viewport(
        &self,
        id: &str,
        width: u32,
        height: u32,
        scale: f64,
        mobile: bool,
    ) -> Result<(), String> {
        if self
            .tabs()
            .tabs
            .get(id)
            .is_some_and(|tab| tab.desktop_visible)
        {
            return Ok(());
        }
        self.set_viewport(id, width, height, scale, mobile, true)
            .await
    }

    pub(super) async fn set_viewport(
        &self,
        id: &str,
        width: u32,
        height: u32,
        scale: f64,
        mobile: bool,
        from_viewer: bool,
    ) -> Result<(), String> {
        let _viewport = self.lock_viewport(id).await?;
        let (cdp, session) = self.session(id).await?;
        // At 200% zoom a narrow panel needs fewer than 200 CSS pixels.
        // The automation tool keeps its documented minimum.
        let minimum = if from_viewer { 1 } else { 200 };
        cdp.call(
            Some(&session),
            if from_viewer && self.0.kind == BrowserHost::Desktop {
                "Tuki.streamViewport"
            } else {
                "Emulation.setDeviceMetricsOverride"
            },
            json!({
                "width": width.clamp(minimum, 3840),
                "height": height.clamp(minimum, 2160),
                "deviceScaleFactor": scale.clamp(1.0, 3.0),
                "mobile": mobile,
            }),
        )
        .await?;
        if let Some(tab) = self.tabs().tabs.get_mut(id) {
            tab.mobile = mobile;
        }
        Ok(())
    }
}

#[derive(PartialEq)]
struct ComparisonView {
    url: String,
    loader: String,
    viewport: Value,
    layout: Value,
}

async fn comparison_view(cdp: &Cdp, session: &str) -> Result<ComparisonView, String> {
    let tree = cdp
        .call(Some(session), "Page.getFrameTree", json!({}))
        .await?;
    let frame = &tree["frameTree"]["frame"];
    let mut url = frame["url"].as_str().ok_or("Missing page URL")?.to_owned();
    url.push_str(frame["urlFragment"].as_str().unwrap_or_default());
    let loader = frame["loaderId"]
        .as_str()
        .ok_or("Missing page loader")?
        .to_owned();
    let mut metrics = cdp
        .call(Some(session), "Page.getLayoutMetrics", json!({}))
        .await?;
    let viewport = metrics["cssVisualViewport"].take();
    for key in ["pageX", "pageY", "clientWidth", "clientHeight", "scale"] {
        if !viewport[key].is_number() {
            return Err("Missing viewport metrics.".into());
        }
    }
    Ok(ComparisonView {
        url,
        loader,
        viewport,
        layout: metrics["cssLayoutViewport"].take(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::poll;
    use std::pin::pin;

    #[tokio::test]
    async fn a_closed_transport_loses_its_tabs_before_detach_arrives() {
        let browser = Browser::new(BrowserHost::Desktop);
        let (cdp, generation, mut outgoing) = browser.attach_desktop().await.unwrap();
        let mut open = pin!(browser.open(None, None));
        assert!(poll!(&mut open).is_pending());
        let create: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(create["method"], "Tuki.createTab");
        cdp.receive(&json!({"id":create["id"],"result":{}}).to_string());
        assert_eq!(browser.list().active_id, None);
        let tab = open.await.unwrap();
        assert_eq!(browser.list().active_id, Some(tab));

        drop(outgoing);
        assert!(browser.open(None, None).await.is_err());
        assert!(browser.list().tabs.is_empty());
        assert!(browser.cdp_now().is_none());
        let (_new, _, _outgoing) = browser.attach_desktop().await.unwrap();
        browser.detach(generation).await;
        assert!(browser.cdp_now().is_some());
    }

    #[tokio::test]
    async fn late_relay_reply_cannot_publish_a_tab_after_shutdown() {
        let browser = Browser::new(BrowserHost::Desktop);
        let (cdp, _, mut outgoing) = browser.attach_desktop().await.unwrap();
        let mut open = pin!(browser.open(None, None));
        assert!(poll!(&mut open).is_pending());
        let create: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(create["method"], "Tuki.createTab");
        // The reply is buffered, but its caller has not resumed yet.
        cdp.receive(&json!({"id":create["id"],"result":{}}).to_string());
        browser.shutdown().await;
        assert!(open.await.is_err());
        assert!(browser.list().tabs.is_empty());
        assert!(browser.attach_desktop().await.is_none());
        assert!(browser.cdp_now().is_none());
    }

    #[tokio::test]
    async fn resize_waits_for_the_initial_viewer_screenshot() {
        let browser = Browser::new(BrowserHost::Desktop);
        let (cdp, _, mut outgoing) = browser.attach_desktop().await.unwrap();
        let reply = |request: &Value, result: Value| {
            cdp.receive(&json!({"id": request["id"], "result": result}).to_string());
        };
        let mut open = pin!(browser.open(None, None));
        assert!(poll!(&mut open).is_pending());
        let create: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(create["method"], "Tuki.createTab");
        reply(&create, json!({}));
        let tab = open.await.unwrap();
        let enable = tokio::time::timeout(Duration::from_secs(2), outgoing.recv())
            .await
            .expect("missing Page.enable")
            .unwrap();
        let enable: Value = serde_json::from_str(&enable).unwrap();
        assert_eq!(enable["method"], "Page.enable");
        reply(&enable, json!({}));

        let mut viewer = browser.frames();
        let mut other = browser.frames();
        let mut first = pin!(browser.clone().first_frame(tab.clone()));
        assert!(poll!(&mut first).is_pending());
        let metrics: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(metrics["method"], "Page.getLayoutMetrics");
        reply(
            &metrics,
            json!({"cssVisualViewport":{"clientWidth":800,"clientHeight":600}}),
        );
        assert!(poll!(&mut first).is_pending());
        let shot: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(shot["method"], "Page.captureScreenshot");
        assert_eq!(shot["sessionId"], tab);

        let mut resize = pin!(browser.set_viewport(&tab, 640, 480, 1., false, false));
        assert!(poll!(&mut resize).is_pending());
        assert!(outgoing.try_recv().is_err(), "resize raced the screenshot");
        reply(&shot, json!({"data":"/9j/2Q=="}));
        first.await;
        let (Message::Binary(frame), Message::Binary(copy)) = (
            viewer.try_recv().unwrap().message,
            other.try_recv().unwrap().message,
        ) else {
            panic!("Expected binary frames");
        };
        assert_eq!(frame.as_ptr(), copy.as_ptr());
        let header = u16::from_be_bytes([frame[0], frame[1]]) as usize;
        assert_eq!(&frame[2 + header..], &[0xff, 0xd8, 0xff, 0xd9]);
        assert!(poll!(&mut resize).is_pending());
        let command: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(command["method"], "Emulation.setDeviceMetricsOverride");
        assert_eq!(command["sessionId"], tab);
        assert_eq!(
            command["params"],
            json!({"width":640,"height":480,"deviceScaleFactor":1.0,"mobile":false})
        );
        reply(&command, json!({}));
        resize.await.unwrap();
    }
}

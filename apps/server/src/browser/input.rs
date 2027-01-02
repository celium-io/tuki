use super::*;

impl Browser {
    /// Use the same CDP events as a viewer, waiting for each phase before the next.
    pub(super) async fn pointer(
        &self,
        id: &str,
        source: &str,
        target: Option<&str>,
    ) -> Result<(), String> {
        let points = self
            .run(id, json!({"type":"pointer","ref":source,"toRef":target}))
            .await?;
        let (start, end): ([f64; 2], Option<[f64; 2]>) =
            serde_json::from_value(points).map_err(|_| "The control has no visible bounds.")?;
        let (cdp, session) = self.session(id).await?;
        let event = |kind: &str, [x, y]: [f64; 2], held: bool| {
            let move_event = kind == "mouseMoved";
            let params = json!({"type":kind,"x":x, "y":y, "button":if move_event && !held {"none"} else {"left"},
                "buttons": u8::from(held),"clickCount":u8::from(!move_event)});
            cdp.call(Some(&session), "Input.dispatchMouseEvent", params)
        };
        event("mouseMoved", start, false).await?;
        if let Some(end) = end {
            let mut release = Release {
                cdp: &cdp,
                session: &session,
                method: "Input.dispatchMouseEvent",
                params: Some(
                    json!({"type":"mouseReleased","button":"left","buttons":0,"x":end[0],"y":end[1],"clickCount":1}),
                ),
            };
            event("mousePressed", start, true).await?;
            for step in 1..=8 {
                let point =
                    std::array::from_fn(|i| start[i] + (end[i] - start[i]) * f64::from(step) / 8.);
                event("mouseMoved", point, true).await?;
            }
            release.send().await?;
        }
        Ok(())
    }

    pub(super) async fn press(
        &self,
        id: &str,
        reference: Option<String>,
        key: &str,
    ) -> Result<(), String> {
        let (key, code, text) = match key {
            "Enter" => ("Enter", 13, Some("\r")),
            "Space" | " " => (" ", 32, Some(" ")),
            "Tab" => (key, 9, None),
            "Backspace" => (key, 8, None),
            "Escape" => (key, 27, None),
            "Delete" => (key, 46, None),
            "Home" => (key, 36, None),
            "End" => (key, 35, None),
            "PageUp" => (key, 33, None),
            "PageDown" => (key, 34, None),
            "ArrowLeft" => (key, 37, None),
            "ArrowUp" => (key, 38, None),
            "ArrowRight" => (key, 39, None),
            "ArrowDown" => (key, 40, None),
            value if value.chars().count() == 1 && !value.contains(char::is_control) => {
                let c = value.as_bytes()[0];
                (
                    value,
                    if c.is_ascii_alphanumeric() {
                        c.to_ascii_uppercase()
                    } else {
                        0
                    },
                    Some(value),
                )
            }
            _ => return Err("Use a supported key or a single printable character.".into()),
        };
        if let Some(reference) = reference {
            self.run(id, json!({"type":"focus","ref":reference}))
                .await?;
        }
        let (cdp, session) = self.session(id).await?;
        let method = "Input.dispatchKeyEvent";
        let mut params = json!({"key":key, "windowsVirtualKeyCode":code, "type":"keyUp"});
        let mut release = Release {
            cdp: &cdp,
            session: &session,
            method,
            params: Some(params.clone()),
        };
        params["type"] = json!(if text.is_some() {
            "keyDown"
        } else {
            "rawKeyDown"
        });
        if let Some(text) = text {
            params["text"] = json!(text);
        }
        cdp.call(Some(&session), method, params).await?;
        release.send().await
    }

    /// Translate watched input directly to CDP. Keep presses, releases and pastes in wire order.
    pub(super) async fn viewer_input(
        &self,
        command: tuki_protocol::BrowserCommand,
        viewer: &documents::Viewer,
    ) -> Option<tuki_protocol::BrowserEvent> {
        use tuki_protocol::BrowserCommand::{InsertText, Key, Mouse};
        let (id, method, params) = match command {
            Mouse {
                id,
                action,
                x,
                y,
                button,
                buttons,
                click_count,
                modifiers,
                delta_x,
                delta_y,
            } => {
                if action == MouseAction::Down {
                    self.bind_viewer(&id, viewer.clone(), true);
                    if button == "left"
                        && let Some(event) = self.picker(&id, Some((x, y))).await
                    {
                        return Some(event);
                    }
                }
                let kind = match action {
                    MouseAction::Down => "mousePressed",
                    MouseAction::Up => "mouseReleased",
                    MouseAction::Move => "mouseMoved",
                    MouseAction::Wheel => "mouseWheel",
                };
                let button = match button.as_str() {
                    "left" | "middle" | "right" => button.as_str(),
                    _ => "none",
                };
                let params = json!({
                    "type": kind, "x": x, "y": y, "button": button, "buttons": buttons,
                    "clickCount": click_count, "modifiers": modifiers, "deltaX": delta_x, "deltaY": delta_y,
                });
                (id, "Input.dispatchMouseEvent", params)
            }
            Key {
                id,
                action,
                key,
                code,
                key_code,
                modifiers,
                text,
            } => {
                if action == KeyAction::Down {
                    self.bind_viewer(&id, viewer.clone(), true);
                    if matches!(key.as_str(), "Enter" | " " | "F4")
                        && let Some(event) = self.picker(&id, None).await
                    {
                        return Some(event);
                    }
                }
                let text = text.filter(|t| !t.is_empty() && t.chars().count() <= 4);
                let kind = match (action, &text) {
                    (KeyAction::Up, _) => "keyUp",
                    (KeyAction::Down, Some(_)) => "keyDown",
                    (KeyAction::Down, None) => "rawKeyDown",
                };
                let mut params = json!({
                    "type": kind, "key": key, "code": code, "modifiers": modifiers,
                    "windowsVirtualKeyCode": key_code, "nativeVirtualKeyCode": key_code,
                });
                if let Some(text) = text {
                    params["text"] = text.clone().into();
                    params["unmodifiedText"] = text.into();
                }
                (id, "Input.dispatchKeyEvent", params)
            }
            InsertText { id, text } => (id, "Input.insertText", json!({ "text": text })),
            _ => unreachable!("only watched input is forwarded"),
        };
        let session = self.tabs().tabs.get(&id)?.session.clone();
        self.cdp_now()?.send(Some(&session), method, params);
        None
    }

    /// The live connection, without starting a browser.
    pub(super) fn cdp_now(&self) -> Option<Cdp> {
        self.0.live.lock().expect("lock poisoned").clone()
    }
}

/// Don't leave a key or button held if the user revokes control mid-gesture.
struct Release<'a> {
    cdp: &'a Cdp,
    session: &'a str,
    method: &'static str,
    params: Option<Value>,
}

impl Release<'_> {
    async fn send(&mut self) -> Result<(), String> {
        self.cdp
            .call(
                Some(self.session),
                self.method,
                self.params.take().expect("one release"),
            )
            .await
            .map(drop)
    }
}

impl Drop for Release<'_> {
    fn drop(&mut self) {
        if let Some(params) = self.params.take() {
            self.cdp.send(Some(self.session), self.method, params);
        }
    }
}

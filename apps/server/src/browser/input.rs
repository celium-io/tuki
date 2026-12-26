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

    /// Forwards pointer input to a tab. Input is sent in order and not awaited.
    pub fn mouse(&self, id: &str, input: MouseInput) {
        let Some(session) = self.tabs().tabs.get(id).map(|tab| tab.session.clone()) else {
            return;
        };
        let Some(cdp) = self.cdp_now() else { return };
        let kind = match input.action {
            MouseAction::Down => "mousePressed",
            MouseAction::Up => "mouseReleased",
            MouseAction::Move => "mouseMoved",
            MouseAction::Wheel => "mouseWheel",
        };
        let button = match input.button.as_str() {
            "left" | "middle" | "right" => input.button.as_str(),
            _ => "none",
        };
        cdp.send(
            Some(&session),
            "Input.dispatchMouseEvent",
            json!({
                "type": kind, "x": input.x, "y": input.y, "button": button,
                "buttons": input.buttons, "clickCount": input.click_count,
                "modifiers": input.modifiers, "deltaX": input.delta_x, "deltaY": input.delta_y,
            }),
        );
    }

    pub fn key(&self, id: &str, input: KeyInput) {
        let Some(session) = self.tabs().tabs.get(id).map(|tab| tab.session.clone()) else {
            return;
        };
        let Some(cdp) = self.cdp_now() else { return };
        let text = input
            .text
            .filter(|t| !t.is_empty() && t.chars().count() <= 4);
        let kind = match (input.action, &text) {
            (KeyAction::Up, _) => "keyUp",
            (KeyAction::Down, Some(_)) => "keyDown",
            (KeyAction::Down, None) => "rawKeyDown",
        };
        let mut params = json!({
            "type": kind, "key": input.key, "code": input.code, "modifiers": input.modifiers,
            "windowsVirtualKeyCode": input.key_code, "nativeVirtualKeyCode": input.key_code,
        });
        if let Some(text) = text {
            params["text"] = text.clone().into();
            params["unmodifiedText"] = text.into();
        }
        cdp.send(Some(&session), "Input.dispatchKeyEvent", params);
    }

    pub fn insert_text(&self, id: &str, text: &str) {
        let Some(session) = self.tabs().tabs.get(id).map(|tab| tab.session.clone()) else {
            return;
        };
        if let Some(cdp) = self.cdp_now() {
            cdp.send(Some(&session), "Input.insertText", json!({ "text": text }));
        }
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

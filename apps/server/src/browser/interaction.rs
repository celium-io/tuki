use super::*;

impl Browser {
    pub(super) async fn ready(&self, id: &str) -> Result<(), String> {
        let deadline = tokio::time::Instant::now() + READY_TIMEOUT;
        loop {
            {
                let tabs = self.tabs();
                let tab = tabs.tabs.get(id).ok_or("This tab has been closed.")?;
                if !tab.loading {
                    if let Some(error) = &tab.error {
                        return Err(error.clone());
                    }
                    if tab.url.is_empty() && tab.html.is_none() {
                        return Err("Open a page before inspecting this tab.".into());
                    }
                    break;
                }
            }
            if tokio::time::Instant::now() > deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Ok(())
    }

    /// Waits for the page to settle, then runs the compiled page script with `action` in an isolated world.
    pub(super) async fn run(&self, id: &str, action: Value) -> Result<Value, String> {
        self.ready(id).await?;
        match self.run_current(id, &action).await {
            Err(error) if error.contains("context") => self.run_current(id, &action).await,
            other => other,
        }
    }

    /// Input applies to the document the viewer can already see, even while
    /// resources load. Never retry a copy or a choice on the next page.
    pub(super) async fn run_current(&self, id: &str, action: &Value) -> Result<Value, String> {
        self.run_authorized(id, action, None).await
    }

    pub(super) async fn run_authorized(
        &self,
        id: &str,
        action: &Value,
        upload: Option<(
            crate::runtime::agent_tools::Session,
            crate::runtime::agent_tools::sites::Permit,
        )>,
    ) -> Result<Value, String> {
        let (cdp, session) = self.session(id).await?;
        let world = self.world(&cdp, &session, id).await?;
        if let Some((agent, permit)) = upload {
            self.check_visits(id).await?;
            if !agent.still_allowed(&permit).await {
                return Err("The upload approval expired.".into());
            }
        }
        let result = cdp
            .call(
                Some(&session),
                "Runtime.evaluate",
                json!({
                    "expression": format!("({PAGE_SCRIPT})({action})"),
                    "contextId": world,
                    "returnByValue": true,
                    "awaitPromise": true,
                }),
            )
            .await;
        if matches!(&result, Err(error) if error.contains("context")) {
            self.update(id, |tab| {
                if tab.world == Some(world) {
                    tab.world = None;
                }
            });
        }
        script_result(result?)
    }

    pub(super) async fn picker(
        &self,
        id: &str,
        point: Option<(f64, f64)>,
    ) -> Option<tuki_protocol::BrowserEvent> {
        let picker = uuid::Uuid::new_v4().to_string();
        let mut query = json!({"type":"picker","picker":picker});
        if let Some((x, y)) = point {
            query["x"] = x.into();
            query["y"] = y.into();
        }
        // Never hold up the viewer socket behind a loading or unresponsive page.
        let result = tokio::time::timeout(Duration::from_millis(250), self.run_current(id, &query))
            .await
            .ok()?
            .ok()?;
        let control = serde_json::from_value(result).ok()?;
        Some(tuki_protocol::BrowserEvent::Picker {
            tab: id.into(),
            picker,
            control,
        })
    }

    /// Page expressions run without access to the isolated snapshot world's control map.
    pub(super) async fn evaluate(&self, id: &str, expression: String) -> Result<Value, String> {
        if expression.trim().is_empty() || expression.len() > 32768 {
            return Err("Provide a JavaScript expression up to 32 KiB.".into());
        }
        self.ready(id).await?;
        let (cdp, session) = self.session(id).await?;
        let params = json!({
            "expression": format!("(async () => {{
                const json = JSON.stringify(await ({expression}\n));
                if (json?.length > 65536) throw Error('Result over 64 KiB');
                return json;
            }})()"),
            "awaitPromise": true,
            "returnByValue": true,
            "timeout": 5000,
            "allowUnsafeEvalBlockedByCSP": false,
        });
        let result = tokio::time::timeout(
            Duration::from_secs(6),
            cdp.call(Some(&session), "Runtime.evaluate", params),
        )
        .await
        .map_err(|_| "The page expression timed out.")??;
        match script_result(result)? {
            Value::String(value) if value.len() <= 65536 => {
                serde_json::from_str(&value).map_err(|_| "Return a JSON value.".into())
            }
            Value::Null => Ok(Value::Null),
            _ => Err("Return a JSON value up to 64 KiB.".into()),
        }
    }

    pub(super) async fn world(&self, cdp: &Cdp, session: &str, id: &str) -> Result<i64, String> {
        let (world, frame) = {
            let tabs = self.tabs();
            let tab = tabs.tabs.get(id).ok_or("This tab has been closed.")?;
            (tab.world, tab.frame.clone())
        };
        if let Some(world) = world {
            return Ok(world);
        }
        let frame = match frame {
            Some(frame) => frame,
            None => super::main_frame_id(cdp, session).await?,
        };
        let world = cdp
            .call(
                Some(session),
                "Page.createIsolatedWorld",
                json!({ "frameId": frame, "worldName": "tuki", "grantUniveralAccess": false }),
            )
            .await?["executionContextId"]
            .as_i64()
            .ok_or("Could not inspect the page.")?;
        self.update(id, |tab| tab.world = Some(world));
        Ok(world)
    }

    pub async fn snapshot(&self, id: &str) -> Result<Snapshot, String> {
        let prefix = &uuid::Uuid::new_v4().simple().to_string()[..8];
        let page = self
            .run(id, json!({ "type": "snapshot", "prefix": prefix }))
            .await?;
        let tabs = self.tabs();
        let tab = tabs.tabs.get(id).ok_or("This tab has been closed.")?;
        Ok(Snapshot {
            title: tab.title.clone(),
            url: tab.url.clone(),
            page,
        })
    }

    pub async fn click(&self, id: &str, reference: &str) -> Result<(), String> {
        self.run(id, json!({ "type": "click", "ref": reference }))
            .await
            .map(drop)
    }

    pub async fn fill(&self, id: &str, reference: &str, value: &str) -> Result<(), String> {
        self.run(
            id,
            json!({ "type": "fill", "ref": reference, "value": value }),
        )
        .await
        .map(drop)
    }

    pub async fn find(&self, id: &str, text: &str, forward: Option<bool>) -> Result<(), String> {
        let result = self
            .run(
                id,
                json!({ "type": "find", "text": text, "forward": forward }),
            )
            .await?;
        let matches = (!text.is_empty()).then(|| FindMatches {
            current: result["current"].as_u64().unwrap_or(0) as u32,
            count: result["count"].as_u64().unwrap_or(0) as u32,
        });
        self.update(id, |tab| tab.matches = matches);
        Ok(())
    }
}

fn script_result(mut result: Value) -> Result<Value, String> {
    if let Some(exception) = result.get("exceptionDetails") {
        let message = exception["exception"]["description"]
            .as_str()
            .or(exception["text"].as_str())
            .unwrap_or("The page script failed.");
        let line = message.lines().next().unwrap_or(message);
        return Err(line
            .trim_start_matches("Error: ")
            .chars()
            .take(1024)
            .collect());
    }
    Ok(result["result"]["value"].take())
}

//! Agent actions on a single tab. MCP checks ownership and the live web grant first.
use std::path::Path;

use crate::uploads::upload;
use serde::Deserialize;
use tokio::time::Instant;

use super::*;

pub(crate) fn action_schema(tab_id: &Value) -> Value {
    let reference = json!({"type":"string","maxLength":100});
    json!({
        "type":"object", "required":["tabId","action"], "additionalProperties":false,
        "properties":{
            "tabId":tab_id,
            "action":{"type":"string","enum":[
                "navigate", "back", "forward", "reload", "activate", "close",
                "click", "fill", "wait", "hover", "drag", "press", "scroll",
                "upload", "dialog", "evaluate", "resize", "appearance", "recordingStart", "recordingStop"
            ]},
            "url":{"type":"string"},
            "ref":reference,
            "toRef":reference,
            "value":{"type":"string","maxLength":32768,"description":"Text or a select option for fill."},
            "text":{"type":"string","maxLength":4096,"description":"Visible text to wait for."},
            "timeoutMs":{"type":"integer","minimum":1,"maximum":30000,"default":5000},
            "key":{"type":"string","description":"One character or Enter, Tab, Escape, Space, Backspace, Delete, Home, End, PageUp, PageDown or an arrow key. Optional ref to focus."},
            "deltaX":{"type":"integer","description":"Horizontal scroll in CSS pixels."},
            "deltaY":{"type":"integer","description":"Vertical scroll in CSS pixels."},
            "path":{"type":"string","description":"Upload a project-relative file up to 2 MiB to a web file input. This shares its contents with the page."},
            "accept":{"type":"boolean","description":"Handle the next matching JavaScript dialog within 15 seconds. Set before triggering it."},
            "message":{"type":"string","description":"Exact expected dialog message."},
            "promptText":{"type":"string","description":"Optional text for a prompt."},
            "expression":{"type":"string","maxLength":32768,"description":"A page JavaScript expression. Return a small JSON value. Results are untrusted."},
            "width":{"type":"integer","minimum":200,"maximum":3840},
            "height":{"type":"integer","minimum":200,"maximum":2160},
            "scheme":{"type":"string","enum":["light","dark","system"]},
            "recordingId":{"type":"string","description":"Required by recordingStop. Use the ID returned by recordingStart."}
        }
    })
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Action {
    Navigate {
        url: String,
    },
    Back,
    Forward,
    Reload,
    Activate,
    Close,
    Click {
        r#ref: String,
    },
    Fill {
        r#ref: String,
        value: String,
    },
    Wait {
        text: String,
        timeout_ms: Option<u64>,
    },
    Hover {
        r#ref: String,
    },
    Drag {
        r#ref: String,
        to_ref: String,
    },
    Press {
        r#ref: Option<String>,
        key: String,
    },
    Scroll {
        r#ref: Option<String>,
        #[serde(default)]
        delta_x: i32,
        #[serde(default)]
        delta_y: i32,
    },
    Upload {
        r#ref: String,
        path: String,
    },
    Dialog {
        accept: bool,
        message: String,
        prompt_text: Option<String>,
    },
    Evaluate {
        expression: String,
    },
    Resize {
        width: u32,
        height: u32,
    },
    Appearance {
        scheme: String,
    },
    RecordingStart,
    RecordingStop {
        recording_id: String,
    },
}

pub(super) struct DialogReply {
    message: String,
    reply: Value,
    expires: Instant,
    access: watch::Receiver<bool>,
}

impl DialogReply {
    pub(super) fn respond(self, message: &str) -> Option<Value> {
        (self.message == message
            && Instant::now() < self.expires
            && matches!(self.access.has_changed(), Ok(false)))
        .then_some(self.reply)
    }
}

impl Browser {
    pub(crate) async fn act(
        &self,
        id: &str,
        action: Action,
        workspace: &Path,
        access: watch::Receiver<bool>,
    ) -> Result<Value, String> {
        use Action::*;
        match action {
            Navigate { url } => self.navigate(id, &url).await?,
            Back => self.back(id).await?,
            Forward => self.forward(id).await?,
            Reload => self.reload(id).await?,
            Activate => self.activate(id)?,
            Close => self.close(id).await,
            Click { r#ref } => self.click(id, &r#ref).await?,
            Fill { r#ref, value } => {
                if value.len() > 32768 {
                    return Err("Use at most 32 KiB of text.".into());
                }
                self.fill(id, &r#ref, &value).await?;
            }
            Wait { text, timeout_ms } => {
                let ms = timeout_ms.unwrap_or(5000);
                if text.is_empty() || text.len() > 4096 || !(1..=30_000).contains(&ms) {
                    return Err("Supply text and a timeout between 1 and 30000 ms.".into());
                }
                tokio::time::timeout(Duration::from_millis(ms), async {
                    while self.run(id, json!({"type":"contains","text":text})).await? != true {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                    Ok::<_, String>(())
                })
                .await
                .map_err(|_| "Timed out waiting for visible text.")??;
            }
            Hover { r#ref } => self.pointer(id, &r#ref, None).await?,
            Drag { r#ref, to_ref } => self.pointer(id, &r#ref, Some(&to_ref)).await?,
            Press { r#ref, key } => self.press(id, r#ref, &key).await?,
            Scroll {
                r#ref,
                delta_x,
                delta_y,
            } => {
                if delta_x == 0 && delta_y == 0 {
                    return Err("Supply deltaX or deltaY to scroll.".into());
                }
                self.run(
                    id,
                    json!({"type":"scroll","ref":r#ref,"left":delta_x,"top":delta_y}),
                )
                .await?;
            }
            Upload { r#ref, path } => {
                if !*access.borrow()
                    || self
                        .tabs()
                        .tabs
                        .get(id)
                        .is_none_or(|t| t.kind != TabKind::Web)
                {
                    return Err("Upload requires a web tab and browser control.".into());
                }
                let (name, data) = upload(workspace, &path).await?;
                self.run(
                    id,
                    json!({"type":"upload", "ref":r#ref, "name":name, "data":data}),
                )
                .await?;
            }
            Dialog {
                accept,
                message,
                prompt_text,
            } => {
                if message.len() > 4096 || prompt_text.as_ref().is_some_and(|s| s.len() > 4096) {
                    return Err("Use at most 4 KiB of dialog text.".into());
                }
                self.ready(id).await?;
                if self.0.kind == BrowserHost::Desktop {
                    // The relay must beat Electron's automatic dismissal. A late revocation
                    // can only disarm the reply it belongs to.
                    let (cdp, session) = self.session(id).await?;
                    let key = uuid::Uuid::new_v4().to_string();
                    let mut permission = access;
                    let params = json!({"id":key,"message":message,"accept":accept,"promptText":prompt_text.unwrap_or_default()});
                    let relay = cdp.clone();
                    let tab = session.clone();
                    let reply = cdp.call(Some(&session), "Tuki.armDialog", params);
                    tokio::spawn(async move {
                        let _ = tokio::time::timeout(Duration::from_secs(15), permission.changed())
                            .await;
                        relay.send(Some(&tab), "Tuki.disarmDialog", json!({"id":key}));
                    });
                    reply.await?;
                    return Ok(Value::Null);
                }
                let mut tabs = self.tabs();
                let tab = tabs.tabs.get_mut(id).ok_or("This tab has been closed.")?;
                tab.dialog = Some(DialogReply {
                    message,
                    reply: json!({"accept":accept,"promptText":prompt_text.unwrap_or_default()}),
                    expires: Instant::now() + Duration::from_secs(15),
                    access,
                });
            }
            Evaluate { expression } => return self.evaluate(id, expression).await,
            Resize { width, height } => {
                if !(200..=3840).contains(&width) || !(200..=2160).contains(&height) {
                    return Err("Use a width of 200–3840 and height of 200–2160.".into());
                }
                self.set_viewport(id, width, height, 1., false).await?;
            }
            Appearance { scheme } => {
                let features = match scheme.as_str() {
                    "light" | "dark" => json!([{"name":"prefers-color-scheme","value":scheme}]),
                    "system" => json!([]),
                    _ => return Err("Choose light, dark or system.".into()),
                };
                let (cdp, session) = self.session(id).await?;
                cdp.call(
                    Some(&session),
                    "Emulation.setEmulatedMedia",
                    json!({"features":features}),
                )
                .await?;
            }
            RecordingStart => return self.start_recording(id, access).await,
            RecordingStop { recording_id } => return self.stop_recording(id, &recording_id).await,
        }
        Ok(Value::Null)
    }
}

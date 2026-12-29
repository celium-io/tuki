//! ACP v2 display-only work is scoped to the owner and the kind of item.
use super::preview::display_block;
use agent_client_protocol::{Error, v2::schema as v};
use base64::prelude::{BASE64_STANDARD, Engine as _};
use std::collections::HashMap;
use tuki_protocol::{PromptImage, ServerMessage as Msg};

const LIMIT: usize = 2 * 1024 * 1024;
#[derive(Default)]
struct Item {
    terminal_id: Option<String>,
    multiple_terminals: bool,
    has_diff: bool,
    changed_paths: Vec<std::path::PathBuf>,
    tool_kind: Option<String>,
    title: Option<String>,
    status: Option<String>,
    output: Vec<u8>,
    attachments: Vec<PromptImage>,
    cancel: bool,
    detail: String,
    input: Option<serde_json::Value>,
    locations: Option<Vec<v::ToolCallLocation>>,
}
type Key = (String, String, String);
#[derive(Default)]
pub(super) struct Work {
    items: HashMap<Key, Item>,
}
pub(super) fn diff_text(d: &v::Diff) -> String {
    let mut lines = vec![];
    for change in &d.changes {
        use v::DiffChangeOperation as Op;
        lines.push(match &change.operation {
            Op::Add(c) => format!("add {}", c.path.0.display()),
            Op::Delete(c) => format!("delete {}", c.path.0.display()),
            Op::Modify(c) => format!("modify {}", c.path.0.display()),
            Op::Move(c) => {
                format!("move {} -> {}", c.old_path.0.display(), c.path.0.display())
            }
            Op::Copy(c) => {
                format!("copy {} -> {}", c.old_path.0.display(), c.path.0.display())
            }
            _ => "[Unsupported change]".into(),
        });
    }
    if let Some(p) = &d.patch {
        lines.push(p.text.clone());
    }
    lines.join("\n")
}

impl Item {
    fn append(&mut self, data: &[u8]) {
        self.output.extend_from_slice(data);
        if self.output.len() > LIMIT {
            self.output.drain(..self.output.len() - LIMIT);
        }
    }
    fn terminal(&mut self, data: &str) -> Result<(), Error> {
        self.append(
            &BASE64_STANDARD
                .decode(data)
                .map_err(|_| Error::invalid_params())?,
        );
        Ok(())
    }
    fn content(&mut self, part: v::ToolCallContent) -> Result<(), Error> {
        use v::ToolCallContent as C;
        let text = match part {
            C::Content(c) => {
                let block = display_block(c.content)?;
                if let Some(file) = crate::updates::media(&block) {
                    if self.attachments.len() < 32 {
                        self.attachments.push(file);
                    }
                    return Ok(());
                }
                crate::updates::plain(block)
            }
            C::Terminal(t) => {
                self.multiple_terminals |= self.terminal_id.is_some();
                self.terminal_id = Some(t.terminal_id.to_string());
                format!("Terminal {}", t.terminal_id)
            }
            C::Session(s) => format!("Session {}", s.session_id),
            C::Diff(d) => {
                self.has_diff = true;
                for change in &d.changes {
                    use v::DiffChangeOperation as Op;
                    let path = match &change.operation {
                        Op::Add(c) => &c.path,
                        Op::Delete(c) => &c.path,
                        Op::Modify(c) => &c.path,
                        Op::Move(c) => &c.path,
                        Op::Copy(c) => &c.path,
                        _ => continue,
                    };
                    if self.changed_paths.len() >= 257 {
                        break;
                    }
                    self.changed_paths.push(path.0.clone());
                }
                diff_text(&d)
            }
            _ => "Unsupported tool content".into(),
        };
        self.append(text.as_bytes());
        Ok(())
    }
    fn cancellable(&self) -> bool {
        self.cancel
            && !matches!(
                self.status.as_deref(),
                Some("completed" | "cancelled" | "failed" | "exited")
            )
    }
}
impl Work {
    pub fn can_cancel(&self, key: &Key) -> bool {
        self.items.get(key).is_some_and(Item::cancellable)
    }
    pub fn update(
        &mut self,
        owner: String,
        update: v::SessionUpdate,
        live: bool,
    ) -> Result<Msg, Error> {
        use v::SessionUpdate as U;
        let (kind, id) = match &update {
            U::TerminalUpdate(t) => ("terminal", t.terminal_id.to_string()),
            U::TerminalOutputChunk(t) => ("terminal", t.terminal_id.to_string()),
            U::ToolCallUpdate(t) => ("tool", t.tool_call_id.to_string()),
            U::ToolCallContentChunk(t) => ("tool", t.tool_call_id.to_string()),
            _ => return Err(Error::invalid_params()),
        };
        let item = self
            .items
            .entry((owner.clone(), kind.into(), id.clone()))
            .or_default();
        let mut metadata = None;
        match update {
            U::TerminalUpdate(t) => {
                metadata = crate::updates::metadata(t.meta);
                t.command.update_to(&mut item.title);
                if !t.output.is_undefined() {
                    item.output.clear();
                    if let Some(out) = t.output.take() {
                        item.terminal(&out.data)?;
                    }
                }
                if !t.exit_status.is_undefined() {
                    item.status = t.exit_status.take().map(|exit| {
                        item.detail = exit
                            .signal
                            .or_else(|| exit.exit_code.map(|code| format!("Exit code {code}")))
                            .unwrap_or_default();
                        "exited".into()
                    });
                }
                if !t.capabilities.is_undefined() {
                    item.cancel =
                        live && t.capabilities.value().is_some_and(|c| c.cancel.is_some());
                }
            }
            U::TerminalOutputChunk(t) => item.terminal(&t.data)?,
            U::ToolCallUpdate(t) => {
                metadata = crate::updates::metadata(t.meta);
                t.title.update_to(&mut item.title);
                if !t.kind.is_undefined() {
                    item.tool_kind = t.kind.take().map(crate::updates::wire_name);
                }
                t.raw_input.update_to(&mut item.input);
                t.locations.update_to(&mut item.locations);
                if !t.status.is_undefined() {
                    item.status = t.status.take().map(crate::updates::wire_name);
                }
                if !t.capabilities.is_undefined() {
                    item.cancel =
                        live && t.capabilities.value().is_some_and(|c| c.cancel.is_some());
                }
                if !t.content.is_undefined() {
                    item.output.clear();
                    item.attachments.clear();
                    item.terminal_id = None;
                    item.multiple_terminals = false;
                    item.has_diff = false;
                    item.changed_paths.clear();
                    for c in t.content.take().unwrap_or_default() {
                        item.content(c)?;
                    }
                }
                if !t.raw_output.is_undefined() {
                    item.detail = t
                        .raw_output
                        .take()
                        .map(|v| v.to_string())
                        .unwrap_or_default();
                }
            }
            U::ToolCallContentChunk(t) => item.content(t.content)?,
            _ => unreachable!(),
        }
        let mut text = String::from_utf8_lossy(&item.output).into_owned();
        if kind == "tool" {
            if text.is_empty() {
                text.clone_from(&item.detail);
            }
            let mut lines = Vec::new();
            if let Some(input) = &item.input {
                lines.push(input.to_string());
            }
            if !text.is_empty() {
                lines.push(text);
            }
            for loc in item.locations.iter().flatten() {
                let line = loc.line.map(|line| format!(":{line}")).unwrap_or_default();
                lines.push(format!("{}{line}", loc.path.0.display()));
            }
            text = lines.join("\n");
        }
        let default = if kind == "tool" {
            "pending"
        } else {
            "in_progress"
        };
        let mut status = item.status.clone().unwrap_or_else(|| default.into());
        if status == "exited" && !item.detail.is_empty() {
            status.clone_from(&item.detail);
        }
        Ok(Msg::Work {
            changed_paths: item.changed_paths.clone(),
            terminal_id: if item.multiple_terminals {
                None
            } else {
                item.terminal_id.clone()
            },
            has_input: Some(item.input.is_some()),
            has_diff: Some(item.has_diff),
            tool_kind: item.tool_kind.clone(),
            metadata,
            owner,
            kind: kind.into(),
            title: item.title.clone().unwrap_or_else(|| format!("{kind} {id}")),
            id,
            text,
            status,
            attachments: item.attachments.clone(),
            cancellable: item.cancellable(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn structured_file_changes_keep_their_paths_and_order() {
        let root = std::env::current_dir().unwrap();
        let old = root.join("old.md");
        let new = root.join("new.md");
        let mut item = Item::default();
        item.content(
            serde_json::from_value(json!({
                "type": "diff",
                "changes": [
                    {"operation":"add", "path":new},
                    {"operation":"delete", "path":old},
                    {"operation":"modify", "path":new},
                    {"operation":"move", "oldPath":old, "path":new},
                    {"operation":"copy", "oldPath":new, "path":old}
                ]
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            item.changed_paths,
            [
                new.clone(),
                old.clone(),
                new.clone(),
                new.clone(),
                old.clone()
            ]
        );
        let (old, new) = (old.display(), new.display());
        assert_eq!(
            String::from_utf8(item.output).unwrap(),
            format!(
                "add {new}\ndelete {old}\nmodify {new}\nmove {old} -> {new}\ncopy {new} -> {old}"
            )
        );
    }

    #[test]
    fn replay_cannot_grant_stop_and_partial_updates_preserve_tool_details() {
        let mut work = Work::default();
        let update=serde_json::from_value(json!({"sessionUpdate":"tool_call_update","toolCallId":"one","kind":"execute","rawInput":{"cmd":"check"},"locations":[{"path":std::env::current_dir().unwrap().join("file.rs"),"line":8}],"capabilities":{"cancel":{}}})).unwrap();
        let key = ("root".into(), "tool".into(), "one".into());
        work.update("root".into(), update, false).unwrap();
        assert!(!work.can_cancel(&key));
        for (capabilities, allowed) in [(json!({"cancel":{}}), true), (json!(null), false)] {
            let update=serde_json::from_value(json!({"sessionUpdate":"tool_call_update","toolCallId":"one","capabilities":capabilities})).unwrap();
            let Msg::Work {
                text, tool_kind, ..
            } = work.update("root".into(), update, true).unwrap()
            else {
                panic!("expected tool")
            };
            assert_eq!(tool_kind.as_deref(), Some("execute"));
            assert!(text.contains("check") && text.contains("file.rs:8"));
            assert_eq!(work.can_cancel(&key), allowed);
        }
    }
}

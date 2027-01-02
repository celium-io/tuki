//! ACP v2 display-only work is scoped to the owner and the kind of item.
use super::preview::display_block;
use agent_client_protocol::{Error, v2::schema as v};
use base64::prelude::{BASE64_STANDARD, Engine as _};
use std::collections::{HashMap, HashSet};
use tuki_protocol::{LiveKind, OutputPreview};
use tuki_protocol::{PromptImage, ServerMessage as Msg};

const LIMIT: usize = 2 * 1024 * 1024;
#[derive(Default)]
struct Item {
    review_denial: Option<String>,
    last_metadata: Option<tuki_protocol::MetadataPatch>,
    granted: Option<std::time::Instant>,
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
    dirty: HashSet<Key>,
    child_changes: HashMap<String, std::time::Instant>,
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
    fn update_raw_output(&mut self, update: &v::ToolCallUpdate) {
        if !update.raw_output.is_undefined() {
            self.review_denial = update
                .raw_output
                .value()
                .and_then(crate::updates::review_reason);
            if self.review_denial.is_some() {
                self.detail.clear();
                return;
            }
            self.detail = update
                .raw_output
                .value()
                .map(ToString::to_string)
                .unwrap_or_default();
        }
    }

    fn display_output(&self, kind: &str) -> &[u8] {
        // A tool can report progress only through rawOutput. A terminal's
        // detail is its exit status and must never stand in for output.
        if kind == "tool" && self.output.is_empty() {
            self.detail.as_bytes()
        } else {
            &self.output
        }
    }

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
fn plain_text(part: &v::ToolCallContent) -> bool {
    matches!(part, v::ToolCallContent::Content(c) if matches!(c.content, v::ContentBlock::Text(_)))
}

impl Work {
    // Keep the authoritative bytes until exit. Only output-only notifications
    // can wait for the next publication. Metadata and controls must stay ordered.
    pub fn buffer(&mut self, owner: &str, update: &v::SessionUpdate) -> Result<bool, Error> {
        use v::SessionUpdate as U;
        let (kind, id) = match update {
            U::TerminalOutputChunk(t) => ("terminal", t.terminal_id.to_string()),
            U::TerminalUpdate(t) if !t.output.is_undefined() && t.exit_status.is_undefined() => {
                ("terminal", t.terminal_id.to_string())
            }
            U::ToolCallUpdate(t)
                if (!t.content.is_undefined() || !t.raw_output.is_undefined())
                    && t.content
                        .value()
                        .is_none_or(|parts| parts.iter().all(plain_text)) =>
            {
                ("tool", t.tool_call_id.to_string())
            }
            U::ToolCallContentChunk(t) if plain_text(&t.content) => {
                ("tool", t.tool_call_id.to_string())
            }
            _ => return Ok(false),
        };
        let key = (owner.to_owned(), kind.into(), id);
        let Some(item) = self.items.get_mut(&key) else {
            return Ok(false);
        };
        let same_meta = |meta: Option<tuki_protocol::MetadataPatch>| {
            meta.is_none() || meta == item.last_metadata
        };
        if matches!(
            item.status.as_deref(),
            Some("completed" | "cancelled" | "failed" | "exited")
        ) {
            return Ok(false);
        }
        match update {
            U::TerminalOutputChunk(t) => item.terminal(&t.data)?,
            U::TerminalUpdate(t)
                if (t.command.is_undefined() || t.command.value() == item.title.as_ref())
                    && (t.capabilities.is_undefined()
                        || t.capabilities.value().is_some_and(|c| c.cancel.is_some())
                            == item.cancel)
                    && same_meta(crate::updates::metadata(t.meta.clone())) =>
            {
                item.output.clear();
                if let Some(output) = t.output.value() {
                    item.terminal(&output.data)?;
                }
            }
            U::ToolCallUpdate(t)
                if item.tool_kind.as_deref() == Some("execute")
                    && item.attachments.is_empty()
                    && item.terminal_id.is_none()
                    && !item.has_diff
                    && (t.title.is_undefined() || t.title.value() == item.title.as_ref())
                    && (t.kind.is_undefined()
                        || t.kind.value().map(crate::updates::wire_name) == item.tool_kind)
                    && (t.status.is_undefined()
                        || t.status.value().map(crate::updates::wire_name) == item.status)
                    && (t.raw_input.is_undefined()
                        || t.raw_input.value() == item.input.as_ref())
                    && t.locations.is_undefined()
                    && (t.capabilities.is_undefined()
                        || t.capabilities.value().is_some_and(|c| c.cancel.is_some())
                            == item.cancel)
                    && same_meta(crate::updates::metadata(t.meta.clone())) =>
            {
                if !t.content.is_undefined() {
                    item.output.clear();
                    for part in t.content.value().into_iter().flatten() {
                        item.content(part.clone())?;
                    }
                }
                item.update_raw_output(t);
            }
            U::ToolCallContentChunk(t) if item.tool_kind.as_deref() == Some("execute") => {
                item.content(t.content.clone())?
            }
            _ => return Ok(false),
        }
        self.dirty.insert(key);
        Ok(true)
    }

    // A report is stamped before it enters the session queue. Repeating Running
    // or refreshing the title does not revoke a previously announced grant.
    pub fn observe_child(
        &mut self,
        owner: &str,
        update: &v::SessionUpdate,
        at: std::time::Instant,
    ) {
        use v::SessionUpdate as U;
        let ended = match update {
            U::SubagentUpdate(s)
                if (!s.state.is_undefined()
                    && !matches!(
                        s.state.value(),
                        Some(v::StateUpdate::Running(_) | v::StateUpdate::RequiresAction(_))
                    ))
                    || (!s.capabilities.is_undefined()
                        && !s.capabilities.value().is_some_and(|c| c.cancel.is_some())) =>
            {
                s.session_id.to_string()
            }
            U::StateUpdate(v::StateUpdate::Idle(_)) => owner.to_owned(),
            _ => return,
        };
        self.child_changes.insert(ended, at);
    }

    pub fn can_stop_child(&self, id: &str, reported: std::time::Instant) -> bool {
        self.child_changes
            .get(id)
            .is_none_or(|ended| *ended <= reported)
    }

    pub fn pending(&self) -> bool {
        !self.dirty.is_empty()
    }

    pub fn previews(&mut self) -> Msg {
        let previews = self
            .dirty
            .drain()
            .map(|key| {
                let bytes = self.items[&key].display_output(&key.1);
                let (owner, kind, id) = key;
                let end = match std::str::from_utf8(bytes) {
                    Err(e) if e.error_len().is_none() => e.valid_up_to(),
                    _ => bytes.len(),
                };
                OutputPreview {
                    owner,
                    id,
                    kind: if kind == "terminal" {
                        LiveKind::Terminal
                    } else {
                        LiveKind::Tool
                    },
                    tool_id: None,
                    text: crate::runtime::agent_tools::secrets::output_preview(
                        &String::from_utf8_lossy(&bytes[..end]),
                    ),
                }
            })
            .collect();
        Msg::LiveOutput {
            hosted: false,
            previews,
        }
    }

    pub fn can_cancel(&self, key: &Key, at: std::time::Instant) -> bool {
        self.items
            .get(key)
            .and_then(|item| item.granted)
            .is_some_and(|start| start <= at)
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
        let key = (owner.clone(), kind.into(), id.clone());
        self.dirty.remove(&key);
        let item = self.items.entry(key.clone()).or_default();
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
                item.update_raw_output(&t);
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
            }
            U::ToolCallContentChunk(t) => item.content(t.content)?,
            _ => unreachable!(),
        }
        if metadata.is_some() {
            item.last_metadata.clone_from(&metadata);
        }
        if item.cancellable() {
            item.granted.get_or_insert_with(std::time::Instant::now);
        } else {
            item.granted = None;
        }
        let running = live
            && (kind == "terminal" || item.tool_kind.as_deref() == Some("execute"))
            && matches!(
                item.status.as_deref(),
                None | Some("in_progress" | "pending" | "paused")
            );
        let output = item.display_output(kind);
        let mut text = if running && output.len() > 8192 {
            self.dirty.insert(key);
            String::new()
        } else {
            String::from_utf8_lossy(output).into_owned()
        };
        if kind == "tool" {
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
        // Direct session viewers receive Work before workspace projection.
        crate::runtime::agent_tools::secrets::redact_text(&mut text, 0, &mut 0);
        let default = if kind == "tool" {
            "pending"
        } else {
            "in_progress"
        };
        let mut status = item.status.clone().unwrap_or_else(|| default.into());
        if status == "exited" && !item.detail.is_empty() {
            status.clone_from(&item.detail);
        }
        let review_denial = item.review_denial.clone().filter(|_| status == "failed");
        if review_denial.is_some() {
            text.clear();
        }
        Ok(Msg::Work {
            review_denial,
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
    fn repeated_running_reports_keep_stop_but_idle_retires_it_before_the_session_drains() {
        let mut work = Work::default();
        let first = std::time::Instant::now();
        let later = first + std::time::Duration::from_secs(1);
        let report = |state: &str| {
            serde_json::from_value(json!({"sessionUpdate":"subagent_update","sessionId":"child","state":{"state":state},"capabilities":{"cancel":{}}})).unwrap()
        };
        work.observe_child("root", &report("running"), later);
        assert!(work.can_stop_child("child", first));
        work.observe_child("root", &report("idle"), later);
        work.observe_child("root", &report("running"), later);
        assert!(!work.can_stop_child("child", first));
        assert!(work.can_stop_child("child", later));
    }

    fn tool_patch(mut fields: serde_json::Value) -> v::SessionUpdate {
        fields["sessionUpdate"] = json!("tool_call_update");
        fields["toolCallId"] = json!("one");
        serde_json::from_value(fields).unwrap()
    }

    #[test]
    fn failed_automatic_review_publishes_only_the_explanation() {
        let mut work = Work::default();
        let failed = tool_patch(
            json!({"status":"failed","rawOutput":{"source":"guardian","decision":"denied","reason":"May delete files","body":"private"}}),
        );
        let Msg::Work {
            review_denial,
            text,
            ..
        } = work.update("root".into(), failed, true).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            review_denial.as_deref(),
            Some("The action may delete files.")
        );
        assert!(text.is_empty());
        let error = tool_patch(
            json!({"status":"failed","rawOutput":{"stderr":"automatic approval review denied the action"}}),
        );
        assert!(matches!(
            work.update("root".into(), error, true).unwrap(),
            Msg::Work {
                review_denial: None,
                ..
            }
        ));
    }

    #[test]
    fn running_tool_shows_raw_progress_and_batches_replacements_until_completion() {
        let mut work = Work::default();
        let start = tool_patch(json!({
            "kind":"execute","status":"in_progress",
            "rawOutput":"starting tuki_secret_01234567-89ab-cdef-0123-456789abcdef"
        }));
        let Msg::Work { text, .. } = work.update("root".into(), start, true).unwrap() else {
            panic!("expected tool")
        };
        assert_eq!(text, r#""starting [credential hidden]""#);

        let large = format!(
            "{}tuki_secret_01234567-89ab-cdef-0123-456789abcdef done",
            "x".repeat(9000)
        );
        for output in ["working", &large] {
            assert!(
                work.buffer("root", &tool_patch(json!({"rawOutput":output})))
                    .unwrap()
            );
        }
        let Msg::LiveOutput { previews, .. } = work.previews() else {
            panic!("expected output")
        };
        assert_eq!(previews.len(), 1);
        assert_eq!(previews[0].text.len(), 8193);
        assert!(previews[0].text.ends_with(r#" done""#));
        assert!(!previews[0].text.contains("456789abcdef"));

        let rename = tool_patch(json!({"title":"Still running"}));
        let Msg::Work { text, .. } = work.update("root".into(), rename, true).unwrap() else {
            panic!("expected renamed tool")
        };
        assert!(text.is_empty(), "large progress belongs in the preview");
        assert!(work.pending());

        let finish = tool_patch(json!({"status":"completed","rawOutput":"result"}));
        assert!(!work.buffer("root", &finish).unwrap());
        let Msg::Work { text, .. } = work.update("root".into(), finish, true).unwrap() else {
            panic!("expected result")
        };
        assert_eq!(text, r#""result""#);
        assert!(!work.pending());
    }

    #[test]
    fn raw_updates_preserve_display_content_and_null_clears_the_fallback() {
        let mut work = Work::default();
        let start = tool_patch(json!({
            "kind":"execute",
            "content":[{"type":"content","content":{"type":"text","text":"visible"}}]
        }));
        work.update("root".into(), start, true).unwrap();
        for (fields, expected) in [
            (json!({"rawOutput":"fallback"}), "visible"),
            (json!({"content":null}), r#""fallback""#),
            (json!({"rawOutput":null}), ""),
        ] {
            assert!(work.buffer("root", &tool_patch(fields)).unwrap());
            let Msg::LiveOutput { previews, .. } = work.previews() else {
                panic!("expected output")
            };
            assert_eq!(previews[0].text, expected);
        }
    }

    #[test]
    fn repeated_metadata_does_not_publish_growing_output_or_unmasked_fragments() {
        let mut work = Work::default();
        let frame = |s: &[u8]| {
            serde_json::from_value(json!({"sessionUpdate":"terminal_update","terminalId":"one","command":"check","capabilities":{"cancel":{}},"output":{"data":BASE64_STANDARD.encode(s)}})).unwrap()
        };
        let stale = std::time::Instant::now();
        work.update("root".into(), frame(b""), true).unwrap();
        assert!(!work.can_cancel(&("root".into(), "terminal".into(), "one".into()), stale));
        let token = "tuki_secret_01234567-89ab-cdef-0123-456789abcdef";
        let mut data = format!(
            "{}{}{}",
            "a".repeat(9000),
            token.repeat(10),
            "x".repeat(7860)
        )
        .into_bytes();
        data.extend_from_slice(&[0xf0, 0x9f]);
        assert!(work.buffer("root", &frame(&data)).unwrap());
        let Msg::LiveOutput { previews, .. } = work.previews() else {
            panic!()
        };
        assert!(!previews[0].text.contains("456789abcdef"));
        assert!(previews[0].text.ends_with('x'));
        assert!(!work.pending());
    }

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
        assert!(!work.can_cancel(&key, std::time::Instant::now()));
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
            assert_eq!(work.can_cancel(&key, std::time::Instant::now()), allowed);
        }
    }
}

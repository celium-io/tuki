//! The thread owns the clock. Only a change of activity dirties the recording.
//! Tool intervals may overlap. Exactly one activity owns each wall-clock tick.
use super::{Entry, Hub, LabFeature, LoadProfile, Result, Value, Viewer, now, uuid};
use crate::storage::ProfileWrite;
use Kind::*;
use std::time::Instant;
use tuki_protocol::{
    ActivityKind as Kind, ProfileCategory, ProfileFlag, ProfileSpan, ProfileStatus as Status,
    ProfileTurn, ThreadProfile,
};

const QUIET: u64 = 30_000;
const STALLED: u64 = 120_000;

#[derive(Default)]
pub(in crate::runtime) struct Recorder {
    current: Option<Turn>,
    // A queued prompt can start before the previous turn's save.
    pending: Vec<ProfileWrite>,
    failures: u8,
    // A reader can combine its open suffix with a later immutable prefix,
    // but must retry across a turn boundary, successful retry or rewind.
    generation: u64,
}

#[derive(Clone)]
struct Tool {
    entry: i64,
    kind: Kind,
    id: String,
    owner: Option<String>,
    wall_ms: u64,
    parts: Vec<ProfileSpan>,
    running: Option<u64>,
}

#[derive(Clone)]
struct Wait {
    id: String,
    kind: Kind,
    tool: Option<String>,
    owner: Option<String>,
    entry: Option<i64>,
}

#[derive(Clone)]
struct Turn {
    edits: super::edits::TurnEdits,
    clock: Instant,
    summary: ProfileTurn,
    model: (Kind, Option<i64>),
    waits: Vec<Wait>,
    tools: Vec<Tool>,
    completed: std::collections::HashSet<i64>,
    compactions: Vec<i64>,
    children: Vec<i64>,
    primary: Option<ProfileSpan>,
    closed: Vec<ProfileSpan>,
    saved: usize,
    dirty: bool,
}

fn category(rows: &mut Vec<ProfileCategory>, kind: Kind) -> &mut ProfileCategory {
    if let Some(i) = rows.iter().position(|r| r.category == kind) {
        return &mut rows[i];
    }
    rows.push(ProfileCategory {
        category: kind,
        ms: 0,
        count: 0,
        tool_ms: kind.is_tool().then_some(0),
    });
    rows.last_mut().unwrap()
}

fn tool_kind(value: &Value) -> Kind {
    match value.as_str() {
        Some("read") => Read,
        Some("edit") => Edit,
        Some("delete") => Delete,
        Some("move") => Move,
        Some("search") => Search,
        Some("execute") => Execute,
        Some("fetch") => Fetch,
        Some("think") => Think,
        Some("switch_mode") => SwitchMode,
        _ => Other,
    }
}

impl Tool {
    fn pause(&mut self, at: u64) {
        if let Some(start) = self.running.take() {
            self.parts.push(ProfileSpan {
                category: self.kind,
                offset_ms: start,
                ms: at - start,
                entry: Some(self.entry),
                status: Some(Status::Unfinished),
            });
        }
    }
}

impl Turn {
    fn new(entry: i64, started: u64, queued_ms: u64) -> Self {
        let mut turn = Self {
            edits: Default::default(),
            clock: Instant::now(),
            summary: ProfileTurn {
                id: uuid(),
                started,
                entry,
                queued_ms,
                between_ms: 0,
                duration_ms: 0,
                active: true,
                prompt: None,
                spans: None,
                flags: vec![],
                categories: vec![],
                rewound: false,
            },
            model: (WaitingForModel, Some(entry)),
            tools: vec![],
            waits: vec![],
            completed: Default::default(),
            compactions: vec![],
            children: vec![],
            primary: None,
            closed: vec![],
            saved: 0,
            dirty: true,
        };
        turn.select();
        turn
    }

    fn elapsed(&self) -> u64 {
        self.clock.elapsed().as_millis() as u64
    }

    fn foreground(&self) -> (Kind, Option<i64>) {
        if let Some(w) = self.waits.first() {
            (w.kind, w.entry)
        } else if self.model.0 == Stopping {
            self.model
        } else if let Some(t) = self.tools.first() {
            (t.kind, Some(t.entry))
        } else if let Some(&entry) = self.compactions.first() {
            (Compacting, Some(entry))
        } else if let Some(&entry) = self.children.first() {
            (ChildAgent, Some(entry))
        } else {
            self.model
        }
    }

    fn close_primary(&mut self) {
        if let Some(s) = self.primary.take()
            && !s.category.is_tool()
        {
            self.closed.push(s);
        }
    }

    fn select(&mut self) {
        let (kind, entry) = self.foreground();
        if self
            .primary
            .as_ref()
            .is_some_and(|s| (s.category, s.entry) == (kind, entry))
        {
            return;
        }
        self.close_primary();
        if !kind.is_tool() {
            category(&mut self.summary.categories, kind).count += 1;
        }
        self.primary = Some(ProfileSpan {
            category: kind,
            offset_ms: self.summary.duration_ms,
            ms: 0,
            entry,
            status: None,
        });
        self.dirty = true;
    }

    fn tick(&mut self, at: u64) {
        let last = self.summary.duration_ms;
        let elapsed = at - last;
        let rows = &mut self.summary.categories;
        for tool in &self.tools {
            if tool.running.is_some() {
                *category(rows, tool.kind).tool_ms.as_mut().unwrap() += elapsed;
            }
        }
        let primary = self.primary.as_mut().unwrap();
        if elapsed >= QUIET && matches!(primary.category, WaitingForModel | Thinking | Responding) {
            let entry = primary.entry;
            self.close_primary();
            self.primary = Some(ProfileSpan {
                category: NoOutput,
                entry,
                offset_ms: last,
                ms: elapsed,
                status: None,
            });
            let row = category(&mut self.summary.categories, NoOutput);
            row.count += 1;
            row.ms += elapsed;
            if elapsed >= STALLED && !self.summary.flags.contains(&ProfileFlag::Stalled) {
                self.summary.flags.push(ProfileFlag::Stalled);
            }
            self.dirty = true;
        } else {
            if primary.category.is_tool() {
                self.tools[0].wall_ms += elapsed;
            }
            category(rows, primary.category).ms += elapsed;
            primary.ms += elapsed;
        }
        self.summary.duration_ms = at;
    }

    fn tool(&mut self, entry: i64, event: &Value, kind: Kind) {
        let at = self.summary.duration_ms;
        if self.completed.contains(&entry) {
            return;
        }
        let index = self
            .tools
            .iter()
            .position(|t| t.entry == entry)
            .unwrap_or_else(|| {
                let id = event["id"].as_str().unwrap_or_default().to_owned();
                let owner = event["owner"].as_str().map(str::to_owned);
                let paused = self
                    .waits
                    .iter()
                    .any(|w| w.owner == owner && w.tool.as_ref() == Some(&id));
                self.tools.push(Tool {
                    entry,
                    id,
                    owner,
                    kind,
                    running: (!paused).then_some(at),
                    wall_ms: 0,
                    parts: vec![],
                });
                category(&mut self.summary.categories, kind).count += 1;
                self.dirty = true;
                self.tools.len() - 1
            });
        // A v2 call can arrive before its kind. Its previous intervals are
        // still in the open suffix, including any parts before an approval.
        let tool = &mut self.tools[index];
        if tool.kind != kind {
            let ms = tool.parts.iter().map(|s| s.ms).sum::<u64>()
                + tool.running.map_or(0, |start| at - start);
            let rows = &mut self.summary.categories;
            let old = category(rows, tool.kind);
            old.count -= 1;
            old.ms -= tool.wall_ms;
            *old.tool_ms.as_mut().unwrap() -= ms;
            rows.retain(|r| r.count != 0);
            tool.kind = kind;
            for part in &mut tool.parts {
                part.category = kind;
            }
            let next = category(rows, kind);
            next.count += 1;
            next.ms += tool.wall_ms;
            *next.tool_ms.as_mut().unwrap() += ms;
            self.dirty = true;
        }
        let status = match event["status"].as_str() {
            Some("completed") => Status::Completed,
            Some("failed" | "cancelled") => Status::Failed,
            _ => return,
        };
        self.completed.insert(entry);
        let mut tool = self.tools.remove(index);
        tool.pause(at);
        for mut part in tool.parts {
            part.status = Some(status);
            self.closed.push(part);
        }
        self.dirty = true;
        if self.model.0 != Stopping {
            self.model = (WaitingForModel, Some(entry));
        }
    }

    fn event(&mut self, event: &Value, entry: i64, at: u64) {
        let kind = event["type"].as_str().unwrap_or_default();
        let role = event["role"].as_str();
        let output = match (kind, role) {
            ("agentText" | "agent", _)
            | ("chunk" | "snapshot" | "media", Some("agent" | "agent_message")) => Some(Responding),
            ("thought", _)
            | ("chunk" | "snapshot" | "media", Some("thought" | "agent_thought")) => Some(Thinking),
            ("plan", _) => Some(WaitingForModel),
            _ => None,
        };
        if let Some(category) = output {
            self.tick(at);
            if self.model.0 != Stopping {
                self.model = (category, Some(entry));
            }
        } else if kind == "tool" || (kind == "work" && event["kind"] == "tool") {
            self.tick(at);
            self.tool(
                entry,
                event,
                tool_kind(&event[if kind == "tool" { "kind" } else { "toolKind" }]),
            );
        } else if kind == "activity"
            && event["id"]
                .as_str()
                .is_some_and(|id| id.starts_with("compact:"))
        {
            self.tick(at);
            self.compactions.retain(|&id| id != entry);
            if matches!(
                event["compactionStatus"].as_str(),
                Some("in_progress" | "pending")
            ) {
                self.compactions.push(entry);
            }
        } else if kind == "subagent" {
            self.tick(at);
            self.children.retain(|&id| id != entry);
            if matches!(
                event["state"].as_str(),
                Some("Running" | "Needs attention" | "Cancelling")
            ) {
                self.children.push(entry);
            }
        } else if kind == "workState" {
            let background = event["state"] == "idle"
                && event["background"]
                    .as_array()
                    .is_some_and(|a| !a.is_empty());
            // A repeated status notification is not evidence of model output.
            if self.model.0 == Stopping || background == (self.model.0 == Background) {
                return;
            }
            self.tick(at);
            self.model = (
                if background {
                    Background
                } else {
                    WaitingForModel
                },
                None,
            );
        } else if matches!(kind, "permission" | "question") {
            self.tick(at);
            let tool = event["toolId"].as_str().map(str::to_owned);
            let owner = event["owner"].as_str().map(str::to_owned);
            let linked = self
                .tools
                .iter_mut()
                .find(|t| t.owner == owner && Some(&t.id) == tool.as_ref());
            self.waits.push(Wait {
                id: event["requestId"].as_str().unwrap_or_default().to_owned(),
                kind: if kind == "question" {
                    Question
                } else {
                    Approval
                },
                entry: linked.map(|t| {
                    t.pause(at);
                    t.entry
                }),
                tool,
                owner,
            });
            self.dirty = true;
        } else {
            return;
        }
        self.select();
    }

    fn answer(&mut self, id: &str, at: u64) {
        let Some(i) = self.waits.iter().position(|w| w.id == id) else {
            return;
        };
        self.tick(at);
        let request = self.waits.remove(i);
        if let Some(tool) = request.tool
            && !self
                .waits
                .iter()
                .any(|w| w.owner == request.owner && w.tool.as_ref() == Some(&tool))
            && let Some(t) = self
                .tools
                .iter_mut()
                .find(|t| t.owner == request.owner && t.id == tool)
        {
            t.running = Some(at);
        }
        self.dirty = true;
        self.select();
    }

    fn snapshot(&self) -> ProfileWrite {
        let mut spans = self.closed.clone();
        if let Some(s) = &self.primary
            && !s.category.is_tool()
        {
            spans.push(s.clone());
        }
        for mut tool in self.tools.iter().cloned() {
            tool.pause(self.summary.duration_ms);
            spans.extend(tool.parts);
        }
        ProfileWrite {
            turn: self.summary.clone(),
            spans,
            from: self.saved,
            discard: false,
        }
    }
}

impl Recorder {
    fn timing(summary: &ProfileTurn) -> (String, u64, u64) {
        let waited = summary
            .categories
            .iter()
            .filter(|c| matches!(c.category, Approval | Question))
            .map(|c| c.ms)
            .sum();
        (summary.id.clone(), summary.started, waited)
    }
    // Only expose the category on the project board, never command text or arguments.
    pub(in crate::runtime) fn activity_label(&self) -> Option<&'static str> {
        let kind = self.current.as_ref()?.primary.as_ref()?.category;
        Some(match kind {
            WaitingForModel => "Waiting for the model",
            Thinking | Think => "Thinking",
            Responding => "Responding",
            Read => "Reading files",
            Edit => "Editing files",
            Delete => "Deleting files",
            Move => "Moving files",
            Search => "Searching",
            Execute => "Running a command",
            Fetch => "Fetching data",
            SwitchMode => "Changing mode",
            Other => "Using a tool",
            Approval => "Waiting for approval",
            Question => "Waiting for an answer",
            Compacting => "Compacting context",
            NoOutput => "No recent output",
            Stopping => "Stopping",
            ChildAgent => "Working with a subagent",
            Background => "Working in the background",
        })
    }

    pub(super) fn live_timing(&self) -> Option<(String, u64, u64)> {
        let t = self.current.as_ref()?;
        let mut timing = Self::timing(&t.summary);
        if t.primary
            .as_ref()
            .is_some_and(|s| matches!(s.category, Approval | Question))
        {
            timing.2 += t.elapsed().saturating_sub(t.summary.duration_ms);
        }
        Some(timing)
    }
    pub(super) fn task_timing(&self) -> Option<(String, u64, u64)> {
        self.live_timing()
            .or_else(|| self.pending.last().map(|p| Self::timing(&p.turn)))
    }

    pub(super) fn start(&mut self, entry: i64, queued_at: Option<u64>) {
        let started = now();
        self.generation += 1;
        self.current = Some(Turn::new(
            entry,
            started,
            started.saturating_sub(queued_at.unwrap_or(started)),
        ));
    }

    pub(super) fn observe_edits(
        &mut self,
        position: i64,
        event: &tuki_protocol::ServerMessage,
        root: &str,
    ) {
        // An ACP tool can finish during a later prompt. Use the original row's turn.
        if let Some(turn) = &mut self.current
            && position >= turn.summary.entry
        {
            turn.edits.observe(event, root);
        }
    }

    pub(super) fn edit_result(&self, interrupted: bool) -> Option<tuki_protocol::EditResult> {
        self.current.as_ref()?.edits.result(interrupted)
    }

    pub(super) fn observe(&mut self, event: &Value, entry: i64) {
        if let Some(t) = &mut self.current {
            t.event(event, entry, t.elapsed());
        }
    }

    // Workspace decisions are separate from ACP. Do not pass the request,
    // its contents or the user's response into the timing model.
    pub(in crate::runtime) fn workspace_wait(&mut self, id: &str, kind: Kind) {
        if let Some(t) = &mut self.current {
            t.tick(t.elapsed());
            t.waits.push(Wait {
                id: id.to_owned(),
                kind,
                tool: None,
                owner: None,
                entry: None,
            });
            t.select();
        }
    }

    pub(in crate::runtime) fn answer(&mut self, id: &str) {
        if let Some(t) = &mut self.current {
            t.answer(id, t.elapsed());
        }
    }

    pub(super) fn stop(&mut self) {
        if let Some(t) = &mut self.current {
            let at = t.elapsed();
            t.tick(at);
            while let Some(w) = t.waits.first() {
                t.answer(&w.id.clone(), at);
            }
            t.model = (Stopping, None);
            t.select();
        }
    }

    pub(super) fn finish(&mut self, interrupted: bool) {
        if let Some(mut t) = self.current.take() {
            self.generation += 1;
            t.tick(t.elapsed());
            t.summary.active = false;
            if interrupted {
                t.summary.flags.push(ProfileFlag::Interrupted);
            }
            self.pending.push(t.snapshot());
        }
    }

    pub(super) fn reject(&mut self) {
        if let Some(t) = self.current.take() {
            self.generation += 1;
            self.pending.push(ProfileWrite {
                turn: t.summary,
                from: 0,
                spans: vec![],
                discard: true,
            });
        }
    }

    pub(super) fn detach(&mut self, positions: &[i64]) {
        self.generation += 1;
        for row in &mut self.pending {
            row.turn.rewound |= positions.contains(&row.turn.entry);
            for span in &mut row.spans {
                if span.entry.is_some_and(|i| positions.contains(&i)) {
                    span.entry = None;
                    row.turn.rewound = true;
                }
            }
        }
    }

    pub(super) fn writes(&self) -> Vec<ProfileWrite> {
        let mut writes = self.pending.clone();
        if let Some(t) = &self.current
            && t.dirty
        {
            writes.push(t.snapshot());
        }
        writes
    }

    pub(super) fn committed(&mut self, ok: bool) -> bool {
        let warn = !ok && self.failures == 1;
        self.failures = if ok {
            0
        } else {
            self.failures.saturating_add(1)
        };
        if ok {
            if !self.pending.is_empty() {
                self.generation += 1;
                self.pending.clear();
            }
            if let Some(t) = &mut self.current {
                t.saved += t.closed.len();
                t.closed.clear();
                t.dirty = false;
            }
        }
        warn
    }
}

mod page;

#[cfg(test)]
mod tests;

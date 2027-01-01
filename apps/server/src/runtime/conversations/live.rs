//! Execution identity and output belong to a live session, never a saved row.
use super::{ClientMessage, Entry, Result, Thread, ThreadStatus, agent_tools, now, uuid};
use tuki_protocol::{LiveJob, LiveKind as Kind, OutputPreview};

const PER_JOB: usize = 8192;
const TOTAL: usize = 32 * 1024;
const MAX_JOBS: usize = 32;

// Count the wire representation, including JSON string escapes.
fn wire_tail(text: &str, mut limit: usize) -> &str {
    for (index, c) in text.char_indices().rev() {
        let cost = match c {
            '"' | '\\' | '\n' | '\r' | '\t' | '\x08' | '\x0c' => 2,
            '\0'..='\x1f' => 6,
            _ => c.len_utf8(),
        };
        if cost > limit {
            return &text[index + c.len_utf8()..];
        }
        limit -= cost;
    }
    text
}

struct Job {
    owner: String,
    id: String,
    terminal: Option<String>,
    // A preview can replace the whole output, even with an empty string.
    preview_changed: bool,
    view: LiveJob,
}

#[derive(Default)]
pub(in crate::runtime) struct Activity {
    jobs: Vec<Job>,
}

fn tail(text: &str, limit: usize) -> &str {
    &text[text.ceil_char_boundary(text.len().saturating_sub(limit))..]
}

impl Job {
    fn output(&mut self, text: &str) {
        self.view.truncated = text.len() > PER_JOB;
        self.view.output = tail(text, PER_JOB).to_owned();
    }

    fn matches(&self, p: &OutputPreview) -> bool {
        self.owner == p.owner && self.id == p.id && self.view.kind == p.kind
    }
}

impl Activity {
    pub(super) fn has_hosted(&self) -> bool {
        self.jobs.iter().any(|j| j.view.kind == Kind::Hosted)
    }

    pub(super) fn detach(&mut self, positions: &[i64]) {
        self.jobs
            .retain(|j| positions.binary_search(&j.view.position).is_err());
    }

    fn upsert(
        &mut self,
        entry: &Entry,
        kind: Kind,
        owner: &str,
        id: &str,
        allowed: bool,
    ) -> Option<&mut Job> {
        let row = &entry.fields;
        let index = self
            .jobs
            .iter()
            .position(|j| j.view.kind == kind && j.owner == owner && j.id == id)
            .or_else(|| {
                if self.jobs.len() >= MAX_JOBS {
                    return None;
                }
                self.jobs.push(Job {
                    owner: owner.into(),
                    id: id.into(),
                    terminal: None,
                    preview_changed: false,
                    view: LiveJob {
                        run: uuid(),
                        kind,
                        position: entry.position,
                        started_at: now(),
                        title: String::new(),
                        output: String::new(),
                        truncated: false,
                        background: false,
                        background_index: None,
                        cancellable: allowed,
                    },
                });
                Some(self.jobs.len() - 1)
            })?;
        let job = &mut self.jobs[index];
        if job.view.cancellable != allowed {
            job.view.run = uuid();
            job.view.cancellable = allowed;
        }
        let title = row["title"]
            .as_str()
            .or_else(|| row["description"].as_str())
            .unwrap_or(if kind == Kind::Subagent {
                "Subagent"
            } else {
                "Command"
            });
        job.view.title = title[..title.floor_char_boundary(title.len().min(128))].into();
        Some(job)
    }

    pub(super) fn observe(&mut self, entry: &Entry, child_message: bool) {
        let row = &entry.fields;
        let allowed = row["cancellable"] == true;
        let str_field = |key: &str| row[key].as_str().unwrap_or_default();
        match str_field("type") {
            "work" => {
                let kind = if row["kind"] == "terminal" {
                    Kind::Terminal
                } else {
                    Kind::Tool
                };
                if !allowed
                    && (!matches!(str_field("status"), "in_progress" | "pending" | "paused")
                        || kind == Kind::Tool && row["toolKind"] != "execute")
                {
                    self.jobs
                        .retain(|j| j.view.kind != kind || j.view.position != entry.position);
                    return;
                }
                let Some(job) =
                    self.upsert(entry, kind, str_field("owner"), str_field("id"), allowed)
                else {
                    return;
                };
                job.terminal = row["terminalId"].as_str().map(str::to_owned);
                job.preview_changed = false;
                let text = str_field("text");
                job.output(if row["hasInput"] == true {
                    text.split_once('\n').map_or("", |(_, output)| output)
                } else {
                    text
                });
            }
            "subagent" => {
                if !allowed
                    && !matches!(
                        str_field("state"),
                        "Running" | "Needs attention" | "Cancelling"
                    )
                {
                    self.jobs.retain(|j| {
                        j.view.kind != Kind::Subagent || j.view.position != entry.position
                    });
                    return;
                }
                let Some(job) =
                    self.upsert(entry, Kind::Subagent, "", str_field("sessionId"), allowed)
                else {
                    return;
                };
                if child_message
                    && let Some(messages) = row["messages"].as_array()
                    && let Some(last) = messages.iter().rev().find(|m| {
                        (m["role"] == "agent" || m["role"].is_null()) && m["text"].is_string()
                    })
                {
                    job.output(last["text"].as_str().unwrap_or_default());
                }
            }
            _ => {}
        }
    }
}

impl Thread {
    pub(in crate::runtime) fn preview_output(
        &mut self,
        hosted: bool,
        previews: Vec<OutputPreview>,
    ) -> bool {
        let mut changed = false;
        if hosted {
            let jobs = &mut self.chat.activity.jobs;
            let old = jobs.len();
            jobs.retain(|j| j.view.kind != Kind::Hosted || previews.iter().any(|p| j.matches(p)));
            changed = old != jobs.len();
        }
        for mut p in previews {
            agent_tools::secrets::redact_text(&mut p.text, 0, &mut 0);
            if let Some(job) = self.chat.activity.jobs.iter_mut().find(|j| j.matches(&p)) {
                if job.view.output != tail(&p.text, PER_JOB)
                    || job.view.truncated != (p.text.len() > PER_JOB)
                {
                    job.output(&p.text);
                    job.preview_changed = true;
                    changed = true;
                }
            } else if hosted && let Some(tool) = &p.tool_id {
                let root = self.meta.fields["sessionId"] == p.owner;
                if let Some(entry) = self.entries[self.session_start()..].iter().rev().find(|e| {
                    if root {
                        e.fields["type"] == "tool" && e.fields["id"] == *tool
                    } else {
                        e.fields["type"] == "subagent" && e.fields["sessionId"] == p.owner
                    }
                }) && let Some(job) =
                    self.chat
                        .activity
                        .upsert(entry, Kind::Hosted, &p.owner, &p.id, true)
                {
                    job.output(&p.text);
                    job.preview_changed = !p.text.is_empty();
                    changed = true;
                }
            }
        }
        changed
    }

    pub(in crate::runtime) fn live_jobs(&self, phone: bool) -> Vec<LiveJob> {
        let jobs = &self.chat.activity.jobs;
        if jobs.is_empty() {
            return vec![];
        }
        let share = (TOTAL - 2) / jobs.len();
        let listed = self.chat.fields["workState"]["background"].as_array();
        jobs.iter()
            .map(|job| {
                let mut view = job.view.clone();
                // Membership affects presentation only. Only the current session can grant Stop.
                let prefix = match view.kind {
                    Kind::Subagent => "Agent ",
                    Kind::Tool => "Tool ",
                    _ => "Terminal ",
                };
                view.background_index = listed.and_then(|items| {
                    items
                        .iter()
                        .position(|v| {
                            v.as_str().and_then(|s| s.strip_prefix(prefix)) == Some(job.id.as_str())
                                && (view.kind == Kind::Subagent
                                    || self.meta.fields["sessionId"] == job.owner)
                        })
                        .map(|i| i as u32)
                });
                if view.kind == Kind::Terminal && view.background_index.is_none() {
                    view.background_index = listed.and_then(|items| {
                        items
                            .iter()
                            .position(|v| {
                                let Some(id) = v.as_str().and_then(|s| s.strip_prefix("Tool "))
                                else {
                                    return false;
                                };
                                jobs.iter().any(|j| {
                                    j.owner == job.owner
                                        && self.meta.fields["sessionId"] == j.owner
                                        && j.id == id
                                        && j.terminal.as_deref() == Some(job.id.as_str())
                                })
                            })
                            .map(|i| i as u32)
                    });
                }
                let linked = job.terminal.as_deref().is_some_and(|id| {
                    jobs.iter().any(|j| {
                        j.owner == job.owner && j.view.kind == Kind::Terminal && j.id == id
                    })
                });
                view.background = !linked
                    && (view.background_index.is_some()
                        || view.kind == Kind::Hosted
                        || (self.chat.status == ThreadStatus::Ready
                            && (view.kind != Kind::Tool || view.cancellable)));
                view.cancellable &= !phone;
                let output = std::mem::take(&mut view.output);
                let overhead = serde_json::to_vec(&view).expect("live job").len() + 1;
                let visible = wire_tail(&output, share.saturating_sub(overhead));
                view.truncated |= visible.len() < output.len();
                view.output = visible.to_owned();
                view
            })
            .collect()
    }

    pub(super) fn retain_interrupted_output(&mut self) {
        for job in &self.chat.activity.jobs {
            let view = &job.view;
            if !job.preview_changed || view.kind == Kind::Subagent {
                continue;
            }
            let Ok(i) = self
                .entries
                .binary_search_by_key(&view.position, |e| e.position)
            else {
                continue;
            };
            let row = &mut self.entries[i].fields;
            let field = match row["type"].as_str() {
                Some("work") => "text",
                Some("tool") => "detail",
                _ => continue,
            };
            let previous = row[field].as_str().unwrap_or_default();
            if view.kind == Kind::Hosted && previous.ends_with(&view.output) {
                continue;
            }
            let input = if row["hasInput"] == true {
                previous.lines().next().unwrap_or_default()
            } else {
                ""
            };
            let label = if view.truncated {
                "[Latest output]\n"
            } else {
                ""
            };
            row[field] = format!(
                "{input}{}{label}{}",
                if input.is_empty() || view.output.is_empty() {
                    ""
                } else {
                    "\n"
                },
                view.output
            )
            .into();
            self.dirty.push(i);
        }
    }

    pub(in crate::runtime) fn stop_work(&self, run: &str) -> Result<()> {
        self.stop_target(run)?;
        self.enqueue(super::Input::StopWork(run.to_owned()))
    }

    pub(super) fn stop_target(&self, run: &str) -> Result<ClientMessage> {
        let Some(job) = self
            .chat
            .activity
            .jobs
            .iter()
            .find(|j| j.view.run == run && j.view.cancellable)
        else {
            return Err("This job can no longer be stopped.".into());
        };
        let kind = match job.view.kind {
            Kind::Subagent => {
                return Ok(ClientMessage::CancelChild {
                    session_id: job.id.clone(),
                });
            }
            Kind::Terminal => "terminal",
            Kind::Tool => "tool",
            Kind::Hosted => "hosted",
        };
        Ok(ClientMessage::CancelWork {
            owner: job.owner.clone(),
            kind: kind.into(),
            id: job.id.clone(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn thread() -> Thread {
        Thread::new(
            json!({"id":"chat","provider":"sample","workspace":"project","sessionId":"root"}),
            vec![],
            Value::Null,
        )
        .unwrap()
    }

    #[test]
    fn the_same_child_can_start_another_run_without_reviving_stale_stop() {
        let mut t = thread();
        let state = |name: &str| json!({"type":"subagent","sessionId":"worker","state":name,"cancellable":name=="Running"});
        t.content(state("Running"), true);
        assert!(t.live_jobs(false).is_empty());
        t.content(state("Running"), false);
        t.content(
            json!({"type":"childText","sessionId":"worker","text":"Earlier task"}),
            false,
        );
        let first = t.live_jobs(false).remove(0);
        assert_eq!(first.output, "Earlier task");
        t.content(state("Idle"), false);
        assert!(t.live_jobs(false).is_empty());
        t.content(state("Running"), false);
        let second = t.live_jobs(false).remove(0);
        assert_eq!(first.position, second.position);
        assert!(second.output.is_empty());
        assert_ne!(first.run, second.run);
        assert!(
            t.stop_work(&first.run)
                .unwrap_err()
                .to_string()
                .contains("no longer")
        );
        assert!(second.cancellable);
        assert!(!t.live_jobs(true)[0].cancellable);
        t.chat.activity.detach(&[second.position]);
        assert!(t.live_jobs(false).is_empty());
    }

    #[test]
    fn a_background_tool_can_be_represented_by_its_terminal_while_the_turn_runs() {
        let mut t = thread();
        t.chat.status = ThreadStatus::Working;
        t.chat.fields["workState"] =
            json!({"state":"running","background":["Tool check","Other work"]});
        t.content(json!({"type":"work","owner":"root","kind":"tool","id":"check","toolKind":"execute","terminalId":"suite","status":"in_progress","title":"Check","text":"","cancellable":true}),false);
        t.content(json!({"type":"work","owner":"root","kind":"terminal","id":"suite","status":"in_progress","title":"Check","text":"ok","cancellable":true}),false);
        let active = t
            .live_jobs(false)
            .into_iter()
            .filter(|j| j.background)
            .collect::<Vec<_>>();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].kind, Kind::Terminal);
        assert_eq!(active[0].background_index, Some(0));
    }

    #[test]
    fn disconnect_keeps_input_and_respects_cleared_or_shortened_progress() {
        for (text, expected) in [("", "check"), ("done", "check\ndone")] {
            let mut t = thread();
            t.content(json!({
                "type":"work","owner":"root","kind":"tool","id":"one","toolKind":"execute",
                "status":"in_progress","title":"Check","hasInput":true,"text":"check\nalmost done"
            }), false);
            assert!(t.preview_output(
                false,
                vec![OutputPreview {
                    owner: "root".into(),
                    kind: Kind::Tool,
                    id: "one".into(),
                    tool_id: None,
                    text: text.into(),
                }]
            ));
            assert_eq!(t.live_jobs(false)[0].output, text);
            t.disconnect();
            assert_eq!(t.entries[0].fields["text"], expected);
        }
    }

    #[test]
    fn clipped_previews_mask_credentials_and_share_the_budget_without_touching_history() {
        let mut t = thread();
        let token = "tuki_secret_01234567-89ab-cdef-0123-456789abcdef";
        for id in 0..8 {
            t.content(json!({"type":"work","owner":"root","kind":"terminal","id":id.to_string(),"status":"in_progress","title":"Check","text":"","cancellable":false}),false);
            let output = format!("{}{}{}", "…".repeat(1400), token, "🌍".repeat(1018));
            t.preview_output(
                false,
                vec![OutputPreview {
                    owner: "root".into(),
                    kind: Kind::Terminal,
                    id: id.to_string(),
                    tool_id: None,
                    text: output,
                }],
            );
        }
        let jobs = t.live_jobs(false);
        assert_eq!(jobs.len(), 8);
        assert!(serde_json::to_vec(&jobs).unwrap().len() <= TOTAL);
        for j in jobs {
            assert!(j.truncated && j.output.ends_with('🌍'));
            assert!(!j.output.contains("456789abcdef"));
        }
        assert!(t.entries.iter().all(|e| e.fields["text"] == ""));
        for job in &mut t.chat.activity.jobs {
            job.output(&"\0\n\"".repeat(4000));
        }
        assert!(serde_json::to_vec(&t.live_jobs(false)).unwrap().len() <= TOTAL);
        t.disconnect();
        assert!(t.live_jobs(false).is_empty());
        assert!(
            t.entries
                .iter()
                .all(|e| e.fields["text"].as_str().unwrap().contains("Latest output"))
        );
    }
}

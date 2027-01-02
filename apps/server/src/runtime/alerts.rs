//! Short-lived delivery markers. Only the pending request owns its lifetime.
//! Nothing here is restored with a transcript or replayed on a new connection.
use super::{Data, Thread, uuid};
use std::collections::VecDeque;
use tuki_protocol::{AlertKind, ThreadAlert};

#[derive(Default)]
pub(super) struct Alerts {
    sequence: u64,
    recent: VecDeque<Recent>,
    other: std::collections::HashMap<String, (ThreadAlert, bool)>,
}

struct Recent {
    sequence: u64,
    event: ThreadAlert,
    claimed: bool,
}

impl Alerts {
    pub(super) fn record(&mut self, event: ThreadAlert) {
        self.sequence += 1;
        if self.recent.len() == 256 {
            self.recent.pop_front();
        }
        self.recent.push_back(Recent {
            sequence: self.sequence,
            event,
            claimed: false,
        });
    }

    pub(super) fn since(&self, cursor: &mut Option<u64>) -> Option<Vec<ThreadAlert>> {
        let previous = cursor.replace(self.sequence)?;
        if previous == self.sequence {
            return None;
        }
        let events = self
            .recent
            .iter()
            .rev()
            .take_while(|r| r.sequence > previous)
            .map(|r| r.event.clone())
            .collect::<Vec<_>>();
        Some(events.into_iter().rev().collect())
    }
}

impl Thread {
    pub(super) fn alert(&self, kind: AlertKind, last_position: Option<i64>) -> Option<ThreadAlert> {
        let id = match kind {
            AlertKind::Question | AlertKind::Approval => {
                self.chat.permissions.last()?.alert_id.clone()
            }
            AlertKind::Completed | AlertKind::Failure => uuid(),
        };
        Some(ThreadAlert {
            id,
            thread_id: self.meta.id.clone(),
            kind,
            last_position,
        })
    }

    fn accepts_alert(&self, event: &ThreadAlert) -> bool {
        if self.composer.is_some() || self.meta.fields["archived"] == true {
            return false;
        }
        match event.kind {
            AlertKind::Question | AlertKind::Approval => {
                self.chat.permissions.iter().any(|p| p.alert_id == event.id)
            }
            AlertKind::Completed | AlertKind::Failure => {
                self.meta.fields["organization"]["type"] != "snoozed"
            }
        }
    }
}

impl Data {
    pub(super) fn accepts_alert(&self, event: &ThreadAlert) -> bool {
        self.threads.get(&event.thread_id).is_some_and(|t| {
            t.accepts_alert(event)
                && (event.kind != AlertKind::Completed || !self.project_snoozed(&t.meta.workspace))
        })
    }

    // Owner-only reviews, usage limits and generic requests have no agent
    // permission ID. Give each uninterrupted wait one local delivery ID.
    pub(super) fn other_alert(&mut self, id: &str) -> Option<ThreadAlert> {
        let Some(thread) = self.threads.get(id).filter(|t| {
            t.needs_attention(false)
                && t.chat.permissions.is_empty()
                && t.composer.is_none()
                && t.meta.fields["archived"] != true
        }) else {
            self.alerts.other.remove(id);
            return None;
        };
        let kind = if thread.github_approval.is_some()
            || thread.message_approval.is_some()
            || thread.site_request.is_some()
        {
            AlertKind::Approval
        } else {
            AlertKind::Question
        };
        let row = self.alerts.other.entry(id.to_owned()).or_insert_with(|| {
            (
                ThreadAlert {
                    id: uuid(),
                    thread_id: id.to_owned(),
                    kind,
                    last_position: None,
                },
                false,
            )
        });
        if row.0.kind != kind {
            row.0.id = uuid();
            row.0.kind = kind;
            row.1 = false;
        }
        // A slower window still needs this ID after a faster one claimed it.
        // Otherwise it may treat the summary as a legacy unclaimed alert.
        Some(row.0.clone())
    }

    pub(super) fn claim_alert(&mut self, id: &str) -> bool {
        if let Some((event, claimed)) = self.alerts.other.values_mut().find(|(e, _)| e.id == id) {
            if *claimed {
                return false;
            }
            *claimed = true;
            return self.threads.get(&event.thread_id).is_some_and(|t| {
                t.needs_attention(false)
                    && t.chat.permissions.is_empty()
                    && t.meta.fields["archived"] != true
            }) && !self.visible.iter().any(|(viewer, threads, focused)| {
                *focused && viewer.strong_count() > 0 && threads.contains(&event.thread_id)
            });
        }
        let Some(row) = self.alerts.recent.iter_mut().find(|row| row.event.id == id) else {
            return false;
        };
        if row.claimed {
            return false;
        }
        row.claimed = true;
        let event = row.event.clone();
        let thread = &event.thread_id;
        self.accepts_alert(&event)
            && !self.visible.iter().any(|(viewer, threads, local)| {
                *local && viewer.strong_count() > 0 && threads.contains(thread)
            })
    }
}

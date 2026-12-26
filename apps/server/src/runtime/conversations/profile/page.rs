//! Join a bounded page of completed turns to the recorder's unsaved tail.
use super::{
    Approval, Entry, Hub, LabFeature, LoadProfile, ProfileSpan, ProfileTurn, ProfileWrite,
    Question, Result, ThreadProfile, Value, Viewer, category,
};
use crate::storage::{ProfileCheckpoint, ProfilePage};
use std::collections::{BTreeMap, HashSet};

impl ProfileCheckpoint {
    pub(crate) fn include(&mut self, t: &mut ProfileTurn) {
        let submitted = t.started.saturating_sub(t.queued_ms);
        t.between_ms = submitted.saturating_sub(self.end.unwrap_or(submitted));
        self.end = Some(t.started.saturating_add(t.duration_ms));
        self.revision += u64::from(!t.active);
        let totals = &mut self.totals;
        totals.between_ms = totals.between_ms.saturating_add(t.between_ms);
        for row in &t.categories {
            let total = category(&mut totals.categories, row.category);
            total.ms = total.ms.saturating_add(row.ms);
            total.count = total.count.saturating_add(row.count);
            if let Some(ms) = &mut total.tool_ms {
                *ms = ms.saturating_add(row.tool_ms.unwrap_or_default());
            }
            if matches!(row.category, Question | Approval) {
                totals.waited_ms = totals.waited_ms.saturating_add(row.ms);
            } else {
                totals.worked_ms = totals.worked_ms.saturating_add(row.ms);
            }
        }
    }
}

impl ProfilePage {
    pub(super) fn project(
        mut self,
        thread_id: String,
        updates: Vec<ProfileWrite>,
        before: Option<&str>,
        turn: Option<&str>,
        limit: u32,
    ) -> Result<ThreadProfile> {
        // A failed save can leave multiple completed turns in memory and a
        // provisional row on disk. Only the recorder knows which are valid.
        let mut reached = before.is_some() && self.before_found;
        for mut update in updates {
            if update.discard {
                continue;
            }
            let row = &mut update.turn;
            self.completed.include(row);
            reached |= before == Some(&row.id);
            if reached || turn.is_some_and(|id| id != row.id) {
                continue;
            }
            if turn.is_some() {
                let mut spans = self
                    .active
                    .take()
                    .filter(|stored| stored.id == row.id)
                    .and_then(|stored| stored.spans)
                    .unwrap_or_default();
                spans.truncate(update.from);
                spans.extend(update.spans);
                row.spans = Some(spans);
            }
            self.rows.push(update.turn);
        }
        if before.is_some() && !reached || turn.is_some() && self.rows.is_empty() {
            return Err("Unknown activity turn.".into());
        }
        let count = if turn.is_some() {
            1
        } else {
            limit.min(50) as usize
        };
        let more = self.rows.len() > count;
        self.rows.reverse();
        self.rows.truncate(count);
        Ok(ThreadProfile {
            thread_id,
            revision: self.completed.revision,
            totals: self.completed.totals,
            turns: self.rows,
            tool_titles: None,
            more,
        })
    }
}

fn tool_title(fields: &Value) -> Option<String> {
    if fields["type"] != "tool" && !(fields["type"] == "work" && fields["kind"] == "tool") {
        return None;
    }
    let title = fields["title"].as_str()?;
    let id = fields["id"].as_str()?;
    // Neither the v1 placeholder nor v2's synthetic "tool <id>" is a display title.
    if title == "Tool" || title == id || title.strip_prefix("tool ") == Some(id) {
        return None;
    }
    let line: String = title
        .chars()
        .take(80)
        .take_while(|c| !c.is_control() && !matches!(c, '\u{2028}' | '\u{2029}'))
        .collect();
    (!line.trim().is_empty()).then_some(line)
}

fn tool_titles(entries: &[Entry], spans: &[ProfileSpan]) -> Option<BTreeMap<i64, String>> {
    // An approval may split a single call into many spans. Stop at the last
    // linked card or the next prompt, even if a restored link is stale.
    let mut positions: HashSet<_> = spans
        .iter()
        .filter(|span| span.category.is_tool())
        .filter_map(|span| span.entry)
        .collect();
    let mut titles = BTreeMap::new();
    for entry in entries {
        if positions.is_empty() || entry.fields["type"] == "user" {
            break;
        }
        if positions.remove(&entry.position)
            && let Some(title) = tool_title(&entry.fields)
        {
            titles.insert(entry.position, title);
        }
    }
    (!titles.is_empty()).then_some(titles)
}

impl Hub {
    pub(in crate::runtime) async fn load_profile(
        &self,
        v: &mut Viewer,
        thread_id: String,
        before: Option<String>,
        turn: Option<String>,
        limit: u32,
    ) -> Result<Value> {
        if v.selected != thread_id && v.watching.as_ref() != Some(&thread_id) {
            return Err("Select this conversation first.".into());
        }
        if turn.is_some() && before.is_some() {
            return Err("Choose a page or a single turn.".into());
        }
        for _ in 0..3 {
            // Project at the time of capture. A tool may finish during I/O.
            let (generation, updates) = {
                let data = self.data.lock().await;
                data.require_lab(LabFeature::ThreadProfiler)?;
                let thread = data.threads.get(&thread_id).ok_or("Unknown thread")?;
                let recorder = &thread.profile;
                let mut updates = recorder.pending.clone();
                if let Some(mut live) = recorder.current.clone() {
                    live.tick(live.elapsed());
                    updates.push(live.snapshot());
                }
                (recorder.generation, updates)
            };
            let page: ProfilePage = serde_json::from_value(
                self.store
                    .run(LoadProfile {
                        thread_id: thread_id.clone(),
                        before: before.clone(),
                        turn: turn.clone(),
                        limit,
                    })
                    .await?,
            )?;
            let projected = page.project(
                thread_id.clone(),
                updates,
                before.as_deref(),
                turn.as_deref(),
                limit,
            );
            let data = self.data.lock().await;
            data.require_lab(LabFeature::ThreadProfiler)?;
            let thread = data.threads.get(&thread_id).ok_or("Unknown thread")?;
            if thread.profile.generation != generation {
                continue;
            }
            let mut profile = projected?;
            for row in &mut profile.turns {
                if !row.rewound
                    && let Ok(i) = thread
                        .entries
                        .binary_search_by_key(&row.entry, |e| e.position)
                {
                    let prompt = &thread.entries[i].fields;
                    if prompt["type"] == "user" {
                        row.prompt = prompt["text"]
                            .as_str()
                            .and_then(|s| s.lines().next())
                            .map(|line| line.chars().take(80).collect());
                        if turn.is_some()
                            && let Some(spans) = &row.spans
                        {
                            profile.tool_titles = tool_titles(&thread.entries[i + 1..], spans);
                        }
                    }
                }
            }
            drop(data);
            if let Some(grant) = v.role.phone() {
                grant.check()?;
            }
            if let Some(spans) = profile.turns.first_mut().and_then(|r| r.spans.as_mut()) {
                spans.sort_by_key(|s| s.offset_ms);
            }
            if turn.is_none() {
                // Long UTF-8 previews and many categories can shorten a page.
                let mut bytes = serde_json::to_vec(&profile.totals)?.len() + thread_id.len() + 128;
                for (index, row) in profile.turns.iter().enumerate() {
                    bytes += serde_json::to_vec(row)?.len() + 1;
                    if bytes >= 50_000 {
                        profile.turns.truncate(index);
                        profile.more = true;
                        break;
                    }
                }
            }
            return Ok(serde_json::to_value(profile)?);
        }
        Err("History changed. Reload the timeline.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Execute, Read, Status};
    use super::*;
    use serde_json::json;

    #[test]
    fn only_linked_tool_cards_in_this_turn_supply_titles() {
        let label = "🪶".repeat(80);
        let entries: Vec<Entry> = serde_json::from_value(json!([
            {"position":3, "type":"tool", "id":"a", "title":format!("{label}extra")},
            {"position":5, "type":"work", "id":"b", "kind":"tool", "title":"Run checks\rmore"},
            {"position":6, "type":"tool", "id":"c", "title":"Unrelated"},
            {"position":7, "type":"work", "kind":"terminal", "id":"d", "title":"Terminal"},
            {"position":8, "type":"user", "text":"Next prompt"},
            {"position":9, "type":"tool", "id":"e", "title":"Later tool"}
        ]))
        .unwrap();
        let span = |category, entry| ProfileSpan {
            category,
            entry,
            offset_ms: 0,
            ms: 1,
            status: category.is_tool().then_some(Status::Completed),
        };
        let mut spans = vec![
            span(Execute, None),
            span(Read, Some(4)),
            span(Approval, Some(6)),
            span(Read, Some(7)),
            span(Execute, Some(9)),
        ];
        assert_eq!(tool_titles(&entries, &spans), None);
        spans.push(span(Read, Some(3)));
        spans.extend([span(Execute, Some(5)), span(Execute, Some(5))]);
        assert_eq!(
            tool_titles(&entries, &spans),
            Some(BTreeMap::from([(3, label), (5, "Run checks".into())]))
        );
    }

    #[test]
    fn missing_and_synthetic_titles_never_use_tool_ids_or_arguments() {
        for title in [None, Some(" "), Some("Tool"), Some("abc"), Some("tool abc")] {
            assert_eq!(
                tool_title(&json!({
                    "type":"work","kind":"tool","id":"abc","title":title,"text":"arguments"
                })),
                None
            );
        }
    }
}

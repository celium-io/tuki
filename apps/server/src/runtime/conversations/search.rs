use crate::runtime::{Hub, Result, Thread};
use tuki_protocol::MessageMatch;

const LIMIT: usize = 40;

impl Thread {
    pub(in crate::runtime) fn searchable_in(&self, root: &str) -> bool {
        self.composer.is_none()
            && self.meta.workspace == root
            && self.meta.fields["archived"] != true
            && self.meta.fields["sideChat"] != true
    }
}

// Map the folded offset back to the original text. Lowercasing can expand a character.
fn excerpt(text: &str, needle: &str) -> Option<String> {
    let offset = text.to_lowercase().find(needle)?;
    let mut folded = 0;
    let mut start = 0;
    let mut end = text.len();
    for (index, ch) in text.char_indices() {
        if folded <= offset {
            start = index;
        }
        if folded >= offset + needle.len() {
            end = index;
            break;
        }
        folded += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
    }
    let left = text[..start]
        .char_indices()
        .rev()
        .nth(35)
        .map_or(0, |(i, _)| i);
    let right = text[end..]
        .char_indices()
        .nth(64)
        .map_or(text.len(), |(i, _)| end + i);
    // The client verifies this exact substring after navigation, including literal ellipses.
    Some(text[left..right].to_owned())
}

impl Hub {
    pub(in crate::runtime) async fn search_messages(
        &self,
        selected: &str,
        root: &str,
        query: &str,
    ) -> Result<Vec<MessageMatch>> {
        let query = query.trim();
        if query.is_empty() || query.chars().count() > 200 {
            return Err("Enter search text of 1 to 200 characters.".into());
        }
        let needle = query.to_lowercase();
        let mut candidates = {
            let data = self.data.lock().await;
            if data
                .threads
                .get(selected)
                .is_none_or(|t| t.meta.workspace != root)
            {
                return Err("Working folder changed.".into());
            }
            data.threads
                .values()
                .filter(|t| t.searchable_in(root))
                .map(|t| (std::cmp::Reverse(t.meta.fields["updated"].as_u64()), t.id()))
                .collect::<Vec<_>>()
        };
        candidates.sort_unstable();
        let mut hits = Vec::new();
        for (_, id) in candidates {
            // Limit lock duration even when a conversation has a long history.
            let mut before = usize::MAX;
            while before > 0 {
                let data = self.data.lock().await;
                let Some(thread) = data.threads.get(&id).filter(|t| t.searchable_in(root)) else {
                    break;
                };
                let end = before.min(thread.entries.len());
                before = end.saturating_sub(256);
                for entry in thread.entries[before..end].iter().rev() {
                    let fields = &entry.fields;
                    if matches!(fields["type"].as_str(), Some("user" | "agent"))
                        && let Some(text) = fields["text"].as_str()
                        && let Some(excerpt) = excerpt(text, &needle)
                    {
                        hits.push(MessageMatch {
                            thread_id: id.clone(),
                            position: entry.position,
                            excerpt,
                        });
                        if hits.len() == LIMIT {
                            return Ok(hits);
                        }
                    }
                }
            }
        }
        Ok(hits)
    }
}

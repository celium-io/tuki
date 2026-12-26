use super::Thread;

impl Thread {
    // Freeze only visible text. Drafts, tools, attachments and decisions belong to the parent.
    pub(in crate::runtime) fn continuation_context(&self) -> String {
        let mut left = 24_000usize;
        let mut lines = vec![];
        for entry in self.entries.iter().rev() {
            let Some(role @ ("user" | "agent")) = entry.fields["type"].as_str() else {
                continue;
            };
            let Some(text) = entry.fields["text"].as_str() else {
                continue;
            };
            let prefix = role.len() + 2 + if lines.is_empty() { 0 } else { 2 };
            if left <= prefix {
                break;
            }
            left -= prefix;
            let start = text
                .char_indices()
                .rev()
                .nth(left)
                .map_or(0, |(i, c)| i + c.len_utf8());
            let line = format!("{role}: {}", &text[start..]);
            left -= text[start..].chars().count();
            lines.push(line);
            if left == 0 {
                break;
            }
        }
        lines.reverse();
        lines.join("\n\n")
    }
}

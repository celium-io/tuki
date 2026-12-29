use super::Thread;

const SAME: &str = "Continue from this conversation in the same project.";
const CHECKOUT: &str = "Continue from this conversation in a separate checkout.";
const NEXT: &str = "\n\nNext task:";

pub(super) fn task_text(prompt: &str) -> &str {
    if (prompt.starts_with(SAME) || prompt.starts_with(CHECKOUT))
        && let Some((_, task)) = prompt.rsplit_once(NEXT)
    {
        return match task.trim() {
            "" => "Continue conversation",
            text => text,
        };
    }
    prompt
}

impl Thread {
    pub(in crate::runtime) fn continuation_draft(&self, checkout: bool) -> String {
        let intro = if checkout { CHECKOUT } else { SAME };
        format!("{intro}\n\n{}{NEXT} ", self.continuation_context())
    }

    // Freeze only visible text. Drafts, tools, attachments and decisions belong to the parent.
    pub(in crate::runtime) fn continuation_context(&self) -> String {
        let mut left = 24_000usize;
        let mut lines = vec![];
        for entry in self.entries.iter().rev() {
            let Some((role, text)) = entry.visible_message() else {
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
            let tail = &text[start..];
            // A clipped fence can look like an opening fence. Markdown ends
            // a quoted block at the next blank line, even with an open fence.
            let line = if tail.contains("```") || tail.contains("~~~") {
                let mut excerpt = Vec::new();
                for row in tail.rsplit('\n') {
                    if left <= 3 {
                        left = 0;
                        break;
                    }
                    let offset = row
                        .char_indices()
                        .rev()
                        .nth(left - 3)
                        .map_or(0, |(i, c)| i + c.len_utf8());
                    let row = &row[offset..];
                    left -= 3 + row.chars().count();
                    excerpt.push(row);
                }
                if excerpt.is_empty() {
                    break;
                }
                excerpt.reverse();
                format!("{role}:\n\n> {}", excerpt.join("\n> "))
            } else {
                left -= tail.chars().count();
                format!("{role}: {tail}")
            };
            lines.push(line);
            if left == 0 {
                break;
            }
        }
        lines.reverse();
        lines.join("\n\n")
    }
}

#[test]
fn a_clipped_fence_cannot_capture_the_next_task() {
    use serde_json::json;
    let text = format!("```rust\n{}\n```\nLast line", "x".repeat(25000));
    let thread = Thread::new(
        json!({"id":"thread","workspace":"project","provider":"claude"}),
        vec![json!({"position":0, "type":"agent", "text":text})],
        json!({}),
    )
    .unwrap();
    for checkout in [false, true] {
        let draft = thread.continuation_draft(checkout);
        assert!(draft.len() < 24100);
        assert!(draft.ends_with("\n> ```\n> Last line\n\nNext task: "));
        assert_eq!(task_text(draft.trim_end()), "Continue conversation");
        assert_eq!(
            task_text(&format!("{draft}Previous task\n\nNext task:")),
            "Continue conversation"
        );
        assert_eq!(task_text(&(draft + "Check spacing")), "Check spacing");
    }
    assert_eq!(
        task_text("A note\n\nNext task: example"),
        "A note\n\nNext task: example"
    );
}

use std::{
    collections::HashSet,
    path::{Component, Path, PathBuf},
};
use tuki_protocol::{EditResult, ServerMessage};

#[derive(Clone, Default)]
pub(super) struct TurnEdits {
    files: HashSet<PathBuf>,
    incomplete: bool,
    partial: bool,
}

impl TurnEdits {
    pub(super) fn observe(&mut self, event: &ServerMessage, root: &str) {
        let (kind, status, paths, diff) = match event {
            ServerMessage::Tool {
                kind,
                status,
                changed_paths,
                ..
            } => (kind, status, changed_paths, false),
            ServerMessage::Work {
                kind,
                tool_kind,
                status,
                changed_paths,
                has_diff,
                ..
            } if kind == "tool" => (tool_kind, status, changed_paths, *has_diff == Some(true)),
            _ => return,
        };
        if !diff && paths.is_empty() && !matches!(kind.as_deref(), Some("edit" | "delete" | "move"))
        {
            return;
        }
        match status.as_str() {
            "completed" => (),
            "failed" | "cancelled" => {
                self.partial = true;
                return;
            }
            _ => return,
        }
        self.incomplete |= paths.is_empty() || paths.len() > 256;
        for path in paths {
            let relative = path.strip_prefix(Path::new(root)).unwrap_or(path);
            if !relative
                .components()
                .any(|part| matches!(part, Component::Normal(_)))
                || !relative
                    .components()
                    .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
                || self.files.len() >= 256
            {
                self.incomplete = true;
                continue;
            }
            self.files.insert(
                relative
                    .components()
                    .filter(|c| matches!(c, Component::Normal(_)))
                    .collect(),
            );
        }
    }

    pub(super) fn result(&self, interrupted: bool) -> Option<EditResult> {
        (self.incomplete || self.partial || !self.files.is_empty()).then_some(EditResult {
            files: self.files.len() as u32,
            incomplete: self.incomplete,
            partial: self.partial || interrupted,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn count_completed_project_paths_once_without_exporting_private_evidence() {
        let mut edits = TurnEdits::default();
        let root = std::env::current_dir().unwrap();
        let tool = |status: &str, paths: Vec<PathBuf>| ServerMessage::Tool {
            review_denial: None,
            kind: Some("edit".into()),
            status: status.into(),
            changed_paths: paths,
            id: "edit".into(),
            title: "Edit".into(),
            detail: String::new(),
            attachments: None,
        };
        let pending = tool("in_progress", vec!["pending".into()]);
        edits.observe(&pending, root.to_str().unwrap());
        assert!(edits.result(false).is_none());
        let completed = tool(
            "completed",
            vec![
                root.join("map"),
                "map".into(),
                "./map".into(),
                "../unrelated".into(),
                ".".into(),
            ],
        );
        assert!(
            !serde_json::to_string(&completed)
                .unwrap()
                .contains("unrelated")
        );
        edits.observe(&completed, root.to_str().unwrap());
        let result = edits.result(false).unwrap();
        assert_eq!(result.files, 1);
        assert!(result.incomplete);
        assert!(!result.partial);
        assert!(edits.result(true).unwrap().partial);
        edits.observe(
            &tool("failed", vec!["another".into()]),
            root.to_str().unwrap(),
        );
        let result = edits.result(false).unwrap();
        assert!(result.partial);
        assert_eq!(result.files, 1);
    }
}

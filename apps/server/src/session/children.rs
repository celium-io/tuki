use super::*;

impl Child {
    pub(super) fn summary(
        &self,
        session_id: String,
        root: Option<&str>,
        metadata: Option<tuki_protocol::MetadataPatch>,
    ) -> ServerMessage {
        ServerMessage::Subagent {
            metadata,
            session_id,
            parent_id: (root != Some(self.parent.as_str())).then(|| self.parent.clone()),
            title: self.title.clone(),
            description: self.description.clone(),
            state: self.state.clone(),
            background: self.background.clone(),
            options: self.options.clone(),
            commands: self.commands.clone(),
            cancellable: Some(self.active && self.cancellable),
        }
    }
}

impl Session {
    pub(super) fn child_output(
        &mut self,
        id: String,
        update: acp::SessionUpdate,
    ) -> Option<ServerMessage> {
        if let acp::SessionUpdate::CurrentModeUpdate(mode) = update {
            return Some(ServerMessage::ChildText {
                session_id: id,
                text: format!("\nMode: {}\n", mode.current_mode_id),
                attachments: None,
            });
        }
        match self.children.get_mut(&id)?.updates.message(update)? {
            ServerMessage::Config { options, .. } => {
                self.child_report(agent::ChildReport::Options(id, options))
            }
            ServerMessage::Commands { commands, .. } => {
                self.child_report(agent::ChildReport::Commands(id, commands))
            }
            other => Some(child_message(id, other)),
        }
    }

    pub(super) fn child_report(&mut self, report: agent::ChildReport) -> Option<ServerMessage> {
        use agent::ChildReport;
        match report {
            ChildReport::State {
                reported,
                parent,
                update,
                background,
            } => {
                let parent = match parent {
                    Some(parent) => parent,
                    None => self
                        .children
                        .get(update.session_id.0.as_ref())?
                        .parent
                        .clone(),
                };
                let id = update.session_id.to_string();
                let summary = self.child(&parent, *update, Some(background))?;
                self.children.get_mut(&id)?.reported = reported;
                Some(summary)
            }
            ChildReport::Options(id, options) => {
                let child = self.children.get_mut(&id)?;
                child.options = Some(options);
                Some(child.summary(id, self.id.as_deref().or(self.replay.as_deref()), None))
            }
            ChildReport::Commands(id, commands) => {
                let child = self.children.get_mut(&id)?;
                child.commands = Some(commands);
                Some(child.summary(id, self.id.as_deref().or(self.replay.as_deref()), None))
            }
        }
    }

    pub(super) fn child(
        &mut self,
        parent: &str,
        update: acp::SubagentUpdate,
        background: Option<Vec<String>>,
    ) -> Option<ServerMessage> {
        let root = self.id.as_deref().or(self.replay.as_deref());
        if root != Some(parent) && !self.children.contains_key(parent) {
            return None;
        }
        let id = update.session_id.to_string();
        if id == parent || root == Some(&id) {
            return None;
        }
        if !self.children.contains_key(&id) && self.children.len() >= 256 {
            return None;
        }
        let replay = self.id.is_none();
        let c = self.children.entry(id.clone()).or_insert_with(|| {
            let mut host =
                crate::host::Host::new(self.host.checkpoints.clone(), self.host.processes.clone());
            host.owner = Some(id.clone());
            Child {
                reported: std::time::Instant::now(),
                updates: Updates::child(id.clone()),
                host,
                active: !replay,
                cancelling: false,
                cancellable: false,
                background: None,
                options: None,
                commands: None,
                title: None,
                description: None,
                state: None,
                parent: parent.into(),
                cwd: None,
                directories: None,
            }
        });
        if c.parent != parent {
            return None;
        }
        update.title.update_to(&mut c.title);
        update.description.update_to(&mut c.description);
        if !replay {
            update.cwd.update_to(&mut c.cwd);
            update.additional_directories.update_to(&mut c.directories);
            if !update.capabilities.is_undefined() {
                let mut caps = None;
                update.capabilities.update_to(&mut caps);
                c.cancellable = caps.is_some_and(|x| x.cancel.is_some());
                if !c.cancellable && c.cancelling {
                    c.cancelling = false;
                    c.state = Some("Running".into());
                    c.active = true;
                }
            }
            if !update.state.is_undefined() {
                let mut state = None;
                update.state.update_to(&mut state);
                c.state = state.map(|s| {
                    match s {
                        acp::StateUpdate::Running(_) => "Running",
                        acp::StateUpdate::Idle(_) => "Idle",
                        acp::StateUpdate::RequiresAction(_) => "Needs attention",
                        _ => "Unknown",
                    }
                    .into()
                });
                c.background = background;
                if c.state.as_deref() == Some("Idle") {
                    c.cancelling = false;
                }
                let running = matches!(c.state.as_deref(), Some("Running" | "Needs attention"));
                c.active = running && !c.cancelling;
                if c.cancelling && running {
                    c.state = Some("Cancelling".into());
                }
                if !c.active {
                    self.withdrawn
                        .extend(c.updates.outstanding().chain(c.host.outstanding()).cloned());
                    c.updates.finish_turn(&c.host);
                    c.host.clear();
                }
            }
        }
        Some(c.summary(id, root, crate::updates::metadata(update.meta)))
    }

    pub(super) fn roots(&self, owner: &str) -> Vec<std::path::PathBuf> {
        let mut id = owner;
        let (mut cwd, mut dirs) = (None, None);
        while let Some(c) = self.children.get(id) {
            cwd = cwd.or(c.cwd.as_ref());
            dirs = dirs.or(c.directories.as_ref());
            id = &c.parent;
        }
        std::iter::once(cwd.unwrap_or(&self.root))
            .chain(dirs.unwrap_or(&self.directories))
            .filter(|path| {
                std::iter::once(&self.root)
                    .chain(&self.directories)
                    .any(|base| crate::host::in_workspace(base, path))
            })
            .cloned()
            .collect()
    }
}

pub(super) fn child_message(session_id: String, message: ServerMessage) -> ServerMessage {
    let mut attachments = None;
    let text = match message {
        ServerMessage::Media {
            mime_type, data, ..
        } => {
            attachments = Some(vec![PromptImage {
                stored: None,
                mime_type,
                data,
                name: None,
            }]);
            String::new()
        }
        ServerMessage::Notice { message, .. } => format!("\n{message}\n"),
        ServerMessage::UserText { text } => format!("\nUser: {text}"),
        ServerMessage::AgentText { text } => text,
        ServerMessage::Chunk {
            message_id,
            role,
            text,
            images,
        } => {
            return ServerMessage::ChildMessage {
                session_id,
                message_id,
                role,
                append: true,
                content_changed: true,
                text,
                attachments: images.unwrap_or_default(),
                metadata: None,
            };
        }
        ServerMessage::Thought { text } => format!("\nReasoning: {text}"),
        ServerMessage::Tool {
            title,
            detail,
            status,
            attachments: files,
            ..
        } => {
            attachments = files;
            format!("\n{title} ({status})\n{detail}\n")
        }
        activity @ ServerMessage::Activity { owner: Some(_), .. } => return activity,
        ServerMessage::Activity { title, text, .. } => format!("\n{title}\n{text}\n"),
        ServerMessage::Plan { entries } => entries
            .into_iter()
            .map(|e| format!("\n{} / {}: {}", e.status, e.priority, e.content))
            .collect(),
        other => format!(
            "\n{}\n",
            serde_json::to_string_pretty(&other).unwrap_or_default()
        ),
    };
    ServerMessage::ChildText {
        session_id,
        text,
        attachments,
    }
}

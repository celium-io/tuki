use super::*;

impl Session {
    pub fn handle(&mut self, message: ClientMessage) -> Option<ServerMessage> {
        match message {
            // The connection handles browser access before the session sees messages.
            ClientMessage::ForkAt { .. } | ClientMessage::BrowserAccess { .. } => None,
            ClientMessage::Rewind { cursor_id } => {
                if !matches!(self.turn, Turn::Idle) || !self.updates.can_rewind(&cursor_id) {
                    return Some(ServerMessage::error("Rewind unavailable."));
                }
                self.commands
                    .try_send(Command::Rewind(cursor_id))
                    .err()
                    .map(|_| ServerMessage::error("Could not rewind."))
            }
            ClientMessage::Answer {
                request_id,
                action,
                content,
            } => {
                let updates = self
                    .children
                    .values_mut()
                    .find(|c| c.updates.has(&request_id))
                    .map(|c| &mut c.updates)
                    .unwrap_or(&mut self.updates);
                updates.answer(&request_id, &action, content);
                None
            }
            ClientMessage::CancelWork { ref owner, .. }
                if self.id.as_ref() != Some(owner) && !self.children.contains_key(owner) =>
            {
                Some(notice("Unknown work owner."))
            }
            ClientMessage::CancelWork { owner, kind, id } if kind == "hosted" => {
                let host = self
                    .children
                    .get_mut(&owner)
                    .map_or(&mut self.host, |c| &mut c.host);
                (!host.stop(id)).then(|| notice("This command is no longer running."))
            }
            ClientMessage::CancelWork { owner, kind, id } => {
                let key = (owner, kind, id);
                let Some(&reported) = self.grants.get(&key) else {
                    return Some(notice("This item cannot be stopped."));
                };
                self.commands
                    .try_send(Command::CancelWork(key.0, key.1, key.2, reported))
                    .err()
                    .map(|_| notice("Agent busy. Try again."))
            }
            ClientMessage::CancelChild { session_id } => {
                let Some(child) = self.children.get_mut(&session_id) else {
                    return Some(notice("Unknown subagent."));
                };
                if !child.active
                    || !child.cancellable
                    || self
                        .child_cancel
                        .try_send((session_id.clone(), child.reported))
                        .is_err()
                {
                    return Some(notice("This subagent cannot be cancelled."));
                }
                self.withdrawn.extend(
                    child
                        .updates
                        .outstanding()
                        .chain(child.host.outstanding())
                        .cloned(),
                );
                child.updates.clear();
                child.host.cancel();
                child.active = false;
                child.cancelling = true;
                child.state = Some("Cancelling".into());
                Some(child.summary(session_id, self.id.as_deref(), None))
            }
            ClientMessage::Providers {
                action,
                data,
                request_id,
            } => self
                .commands
                .try_send(Command::Providers(action, data, request_id))
                .err()
                .map(|_| notice("Provider management unavailable.")),
            ClientMessage::Account { .. } | ClientMessage::StartConfigured { .. } => None,
            ClientMessage::ArchiveSession {
                session_id,
                archived,
            } => self
                .commands
                .try_send(Command::Archive(session_id, archived))
                .err()
                .map(|e| ServerMessage::Notice {
                    message: "Archive unavailable.".into(),
                    failed_session_change: e.into_inner().session_change(),
                }),
            ClientMessage::InspectSession { session_id } => self
                .commands
                .try_send(Command::Inspect(session_id))
                .err()
                .map(|_| notice("Session details unavailable.")),
            ClientMessage::DeleteSession { session_id } => self
                .commands
                .try_send(Command::Delete(session_id))
                .err()
                .map(|e| ServerMessage::Notice {
                    message: "Could not delete the session.".into(),
                    failed_session_change: e.into_inner().session_change(),
                }),
            ClientMessage::PromptWithContext {
                text,
                images,
                links,
            } => self.prompt(
                tuki_protocol::Prompt {
                    text,
                    images,
                    links,
                    ..Default::default()
                },
                None,
                None,
            ),
            ClientMessage::Start | ClientMessage::Fork { .. } | ClientMessage::Import { .. } => {
                None
            }
            ClientMessage::ListSessions { cursor, request_id } => self.id.as_ref().map_or_else(
                || Some(notice("Connect first.")),
                |_| {
                    self.commands
                        .try_send(Command::List { cursor, request_id })
                        .err()
                        .map(|_| notice("Session list unavailable."))
                },
            ),
            ClientMessage::SetTitle { title } => self
                .commands
                .try_send(Command::Title(title))
                .err()
                .map(|_| notice("Could not update agent title.")),
            ClientMessage::Prompt { text } => self.prompt(
                tuki_protocol::Prompt {
                    text,
                    ..Default::default()
                },
                None,
                None,
            ),
            ClientMessage::PromptWithImages { text, images } => self.prompt(
                tuki_protocol::Prompt {
                    text,
                    images,
                    ..Default::default()
                },
                None,
                None,
            ),
            ClientMessage::Cancel => {
                self.cancel();
                None
            }
            ClientMessage::PermissionResponse {
                request_id,
                option_id,
            } if request_id.starts_with("host-") => {
                let host = self
                    .children
                    .values_mut()
                    .find(|c| c.host.outstanding().any(|k| k == &request_id))
                    .map(|c| &mut c.host)
                    .unwrap_or(&mut self.host);
                host.respond(&request_id, option_id.as_deref() == Some("once"));
                None
            }
            ClientMessage::PermissionResponse {
                request_id,
                option_id,
            } => self
                .children
                .values_mut()
                .find(|c| c.updates.has(&request_id))
                .map(|c| &mut c.updates)
                .unwrap_or(&mut self.updates)
                .respond(request_id, option_id),
            ClientMessage::SetConfig { config_id, value } => {
                if !matches!(self.turn, Turn::Idle) {
                    return Some(notice(
                        "Wait for the turn to finish before changing settings.",
                    ));
                }
                if !self
                    .config
                    .iter()
                    .any(|o| o.id == config_id && o.choices.iter().any(|choice| choice.id == value))
                {
                    return Some(notice("That setting is no longer available."));
                }
                if config_id == "mode" && self.requested_mode.is_some() {
                    return Some(notice("An approval mode change is pending."));
                }
                let mode = (config_id == "mode").then(|| value.clone());
                let result = self
                    .commands
                    .try_send(Command::Configure {
                        boolean: self.config.iter().any(|o| o.id == config_id && o.boolean),
                        id: config_id,
                        value,
                    })
                    .err()
                    .map(|_| notice("Unable to change settings. Try again."));
                if result.is_none() && mode.is_some() {
                    self.requested_mode = mode;
                }
                result
            }
        }
    }

    /// Call before each prompt. The agent acts only when the choice changed.
    pub(crate) fn suggest(&self, wanted: bool) {
        // The next message tries again if the queue is full.
        let _ = self.commands.try_send(Command::Suggest(wanted));
    }

    pub(crate) fn prompt(
        &mut self,
        prompt: tuki_protocol::Prompt,
        history: Option<String>,
        submission: Option<agent::submission::Submission>,
    ) -> Option<ServerMessage> {
        if !matches!(self.turn, Turn::Idle) {
            return Some(notice("A turn is already running."));
        }
        let tuki_protocol::Prompt {
            text,
            images,
            file_offsets,
            links,
            layout,
        } = prompt;
        let verbatim = layout.is_some();
        let mut blocks = match prompt_blocks(text, images, layout, file_offsets) {
            Ok(blocks) => blocks,
            Err(message) => {
                return Some(ServerMessage::error(message));
            }
        };
        for uri in links
            .into_iter()
            .filter(|uri| uri.starts_with("file:///"))
            .take(32)
        {
            let name = uri.rsplit('/').next().unwrap_or("File").to_owned();
            blocks.push(acp::ContentBlock::ResourceLink(acp::ResourceLink::new(
                name, uri,
            )));
        }
        let (cancel, cancelled) = oneshot::channel();
        if let Some(stop) = &self.browser_stop {
            stop.send_if_modified(std::mem::take);
        }
        if self
            .commands
            .try_send(Command::Prompt {
                blocks,
                verbatim,
                history,
                cancelled,
                submission,
            })
            .is_err()
        {
            return Some(ServerMessage::error("Agent unavailable. Try again."));
        }
        self.calls = Default::default();
        self.turn = Turn::Running(cancel);
        None
    }

    pub(super) fn cancel(&mut self) {
        if matches!(self.turn, Turn::Running(_))
            && let Turn::Running(signal) = std::mem::replace(&mut self.turn, Turn::Cancelling)
        {
            if let Some(stop) = &self.browser_stop {
                stop.send_replace(true);
            }
            let _ = signal.send(());
            self.updates.clear();
            self.host.cancel();
        }
    }
}

fn prompt_blocks(
    mut text: String,
    images: Vec<PromptImage>,
    layout: Option<Vec<serde_json::Value>>,
    file_offsets: Option<Vec<u32>>,
) -> Result<Vec<acp::ContentBlock>, &'static str> {
    if text.trim().is_empty() && images.is_empty() {
        return Err("Enter a prompt or add an attachment.");
    }
    if images.len() > 8
        || images
            .iter()
            .filter(|i| i.stored.is_none())
            .map(|i| i.data.len())
            .sum::<usize>()
            > 12 * 1024 * 1024
    {
        return Err("Attach up to eight attachments totaling 12 MiB of base64 data.");
    }
    if let Some(layout) = layout {
        return crate::suggestions::restore(&text, images, layout);
    }
    let mut blocks = Vec::with_capacity(images.len() + 1);
    if file_offsets.is_none() && !text.is_empty() {
        blocks.push(acp::ContentBlock::Text(acp::TextContent::new(
            std::mem::take(&mut text),
        )));
    }
    for (index, image) in images.into_iter().enumerate() {
        if image.stored.is_some() {
            if image.data.is_empty() {
                return Err("An attached file is unavailable.");
            }
            blocks.push(acp::ContentBlock::Text(acp::TextContent::new(image.data)));
            continue;
        }
        let kind = AttachmentKind::for_mime(&image.mime_type);
        let named_uri = image.name.as_ref().map(|name| {
            use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
            const NAME: &percent_encoding::AsciiSet =
                &NON_ALPHANUMERIC.remove(b'.').remove(b'-').remove(b'_');
            let encoded = utf8_percent_encode(name, NAME);
            format!("tuki://attachment/{index}/{encoded}")
        });
        if kind == Some(AttachmentKind::Audio) {
            BASE64_STANDARD
                .decode(&image.data)
                .map_err(|_| "Invalid audio data.")?;
            blocks.push(acp::ContentBlock::Audio(
                acp::AudioContent::new(image.data, image.mime_type).meta(image.name.map(|name| {
                    [(
                        "tuki.run/filename".to_owned(),
                        serde_json::Value::String(name),
                    )]
                    .into_iter()
                    .collect::<acp::Meta>()
                })),
            ));
            continue;
        }
        if matches!(kind, Some(AttachmentKind::Text | AttachmentKind::Blob)) {
            let bytes = BASE64_STANDARD
                .decode(&image.data)
                .map_err(|_| "Invalid document.")?;
            let uri = named_uri.unwrap_or_else(|| format!("tuki://attachment/{index}"));
            let resource = if kind == Some(AttachmentKind::Blob) {
                acp::EmbeddedResourceResource::BlobResourceContents(
                    acp::BlobResourceContents::new(image.data, uri).mime_type(image.mime_type),
                )
            } else {
                let text = String::from_utf8(bytes).map_err(|_| "Expected a UTF-8 document.")?;
                acp::EmbeddedResourceResource::TextResourceContents(
                    acp::TextResourceContents::new(text, uri).mime_type(image.mime_type),
                )
            };
            blocks.push(acp::ContentBlock::Resource(acp::EmbeddedResource::new(
                resource,
            )));
            continue;
        }
        if kind != Some(AttachmentKind::Image)
            || image.data.is_empty()
            || BASE64_STANDARD.decode(&image.data).is_err()
        {
            return Err("Expected a base64 PNG, JPEG, WebP or GIF image.");
        }
        blocks.push(acp::ContentBlock::Image(
            acp::ImageContent::new(image.data, image.mime_type).uri(named_uri),
        ));
    }
    let Some(offsets) = file_offsets else {
        return Ok(blocks);
    };
    const INVALID: &str = "Attachment positions changed. Review the draft before sending.";
    if offsets.len() != blocks.len() {
        return Err(INVALID);
    }
    let mut ordered = Vec::with_capacity(2 * blocks.len() + 1);
    let mut start = 0;
    for (offset, file) in offsets.into_iter().zip(blocks) {
        let end = file_position(&text, offset).ok_or(INVALID)?;
        if end < start {
            return Err(INVALID);
        }
        if start < end {
            ordered.push(acp::ContentBlock::Text(acp::TextContent::new(
                &text[start..end],
            )));
        }
        ordered.push(file);
        start = end;
    }
    if start < text.len() {
        ordered.push(acp::ContentBlock::Text(acp::TextContent::new(
            &text[start..],
        )));
    }
    Ok(ordered)
}

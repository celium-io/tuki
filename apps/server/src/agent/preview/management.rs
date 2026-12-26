use super::*;
use crate::agent::management::{
    provider_change_failed, provider_list_failed, provider_request, session_change_failed,
    session_details_failed, session_list_failed, session_title_failed,
};
use std::collections::HashMap;

/// Mutating operations are limited to sessions on the current project's listing.
pub(super) struct Management<'a> {
    pub(super) cx: &'a Connection,
    pub(super) caps: &'a v::SessionCapabilities,
    pub(super) providers: bool,
    pub(super) id: &'a v::SessionId,
    pub(super) cwd: &'a v::AbsolutePath,
    pub(super) listed: HashMap<String, Vec<v::AbsolutePath>>,
}

impl Management<'_> {
    pub(super) async fn execute(&mut self, cmd: Command) -> Result<Msg, Error> {
        let cx = self.cx;
        let caps = self.caps;
        let can_inspect = caps.status.is_some() || caps.options.is_some();
        Ok(match cmd {
            Command::List { cursor, request_id } => {
                let mut req = v::ListSessionsRequest::new()
                    .cwd(self.cwd.clone())
                    .cursor(cursor.map(v::SessionListCursor::new));
                if caps.archive.is_some() {
                    req = req.archived(v::SessionArchiveFilter::Include)
                }
                self.listed.clear();
                let page = cx.request(req).await.map_err(session_list_failed)?;
                let sessions = page
                    .sessions
                    .into_iter()
                    .filter(|s| s.cwd == *self.cwd)
                    .map(|s| {
                        let session_id = s.session_id.to_string();
                        self.listed
                            .insert(session_id.clone(), s.additional_directories.clone());
                        tuki_protocol::SessionSummary {
                            session_id,
                            title: s.title,
                            updated_at: s.updated_at,
                            archived: s.archived.unwrap_or(false),
                            directories: s
                                .additional_directories
                                .into_iter()
                                .map(|d| d.into_inner().display().to_string())
                                .collect(),
                        }
                    })
                    .collect();
                Msg::Sessions {
                    request_id,
                    sessions,
                    cursor: page.next_cursor.map(|s| s.to_string()),
                    can_load: true,
                    can_resume: true,
                    can_inspect,
                    can_delete: caps.delete.is_some(),
                    can_archive: caps.archive.is_some(),
                }
            }
            Command::Inspect(session_id)
                if can_inspect && self.listed.contains_key(&session_id) =>
            {
                let mut details = vec![];
                let mut snapshot = None;
                if caps.status.is_some() {
                    let report = cx
                        .request(v::SessionStatusRequest::new(session_id.clone()))
                        .await
                        .map_err(session_details_failed)?;
                    if matches!(report.status, v::SessionStatus::Open) {
                        details.push("open".into());
                        snapshot = report.state.as_ref().map(super::state_summary);
                    } else {
                        details.push("saved".into());
                    }
                }
                if caps.options.is_some() {
                    let mut request = v::SessionOptionsRequest::new(self.cwd.clone())
                        .session_id(v::SessionId::new(session_id.clone()));
                    if caps.additional_directories.is_some() {
                        request = request.additional_directories(self.listed[&session_id].clone());
                    }
                    let report = cx.request(request).await.map_err(session_details_failed)?;
                    for o in options(report.config_options)? {
                        details.push(format!("{} = {}", o.name, o.value));
                    }
                    // These are advisory. Only the active session may set live commands.
                    details.extend(report.available_commands.into_iter().filter_map(|item| {
                        match item {
                            v::AvailableCommand::Command(cmd) => {
                                Some(format!("Command /{}", cmd.name))
                            }
                            v::AvailableCommand::Skill(skill) => {
                                Some(format!("Skill /{}", skill.name))
                            }
                            _ => None,
                        }
                    }));
                }
                let (foreground, background) = snapshot
                    .map(|(state, items)| (Some(state.into()), items))
                    .unwrap_or_default();
                Msg::SessionDetails {
                    foreground,
                    background,
                    session_id,
                    details,
                }
            }
            Command::Archive(session_id, archived)
                if caps.archive.is_some()
                    && self.listed.contains_key(&session_id)
                    && session_id != self.id.to_string() =>
            {
                if archived {
                    cx.request(v::ArchiveSessionRequest::new(session_id.clone()))
                        .await
                        .map_err(session_change_failed)?;
                } else {
                    cx.request(v::UnarchiveSessionRequest::new(session_id.clone()))
                        .await
                        .map_err(session_change_failed)?;
                }
                Msg::Archived {
                    session_id,
                    archived,
                }
            }
            Command::Delete(session_id)
                if caps.delete.is_some()
                    && self.listed.contains_key(&session_id)
                    && session_id != self.id.to_string() =>
            {
                cx.request(v::DeleteSessionRequest::new(session_id.clone()))
                    .await
                    .map_err(session_change_failed)?;
                self.listed.remove(&session_id);
                Msg::Deleted { session_id }
            }
            Command::Providers(action, data, request_id) if self.providers => {
                let data = data.unwrap_or_default();
                match action.as_str() {
                    "set" => {
                        let request: v::SetProviderRequest = convert(provider_request(&data)?)?;
                        cx.request(request).await.map_err(provider_change_failed)?;
                    }
                    "disable" => {
                        let list = cx
                            .request(v::ListProvidersRequest::new())
                            .await
                            .map_err(provider_list_failed)?;
                        if !list.providers.iter().any(|p| {
                            p.provider_id.0.as_ref() == data && !p.required && p.current.is_some()
                        }) {
                            return Ok(crate::session::notice("This provider cannot be disabled."));
                        }
                        cx.request(v::DisableProviderRequest::new(data))
                            .await
                            .map_err(provider_change_failed)?;
                    }
                    "list" => {}
                    _ => return Err(Error::invalid_params()),
                }
                let list = cx
                    .request(v::ListProvidersRequest::new())
                    .await
                    .map_err(provider_list_failed)?;
                Msg::ProviderList {
                    request_id,
                    providers: serde_json::to_string_pretty(&list.providers)
                        .map_err(|_| Error::invalid_params())?,
                }
            }
            Command::Title(title) if caps.title.is_some() => {
                let saved = cx
                    .request(v::SetSessionTitleRequest::new(self.id.clone(), title))
                    .await
                    .map_err(session_title_failed)?;
                Msg::SessionTitle { title: saved.title }
            }
            _ => crate::session::notice("Operation unavailable in this ACP preview session."),
        })
    }
}

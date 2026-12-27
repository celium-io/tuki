//! Claude decides whether to predict the next message when its process starts.
//! Reopen the session on the same connection to change that. A new connection
//! would drop the access the user gave this thread.
use super::{Connection, Error, root_options, v};
use std::time::Duration;
use tuki_protocol::ConfigOption;

pub(super) struct Reopen {
    /// The same folders, servers and instructions as the first request.
    pub request: v::ResumeSessionRequest,
    /// What the running process was started with. `None` if it can't change.
    pub suggesting: Option<bool>,
    /// Claude saves a session once it starts working. Before that it can't resume.
    pub saved: bool,
}

impl Reopen {
    pub fn due(&self, wanted: bool) -> bool {
        self.saved && self.suggesting.is_some_and(|now| now != wanted)
    }

    /// Send nothing after an error. The next connection starts with the right choice.
    pub async fn run(
        &mut self,
        cx: &Connection,
        suggest: bool,
        settings: &[ConfigOption],
    ) -> Result<(Vec<ConfigOption>, Vec<v::AvailableCommand>), Error> {
        let failed = |_| {
            Error::new(
                agent_client_protocol::ErrorCode::INTERNAL_ERROR,
                "Could not apply the suggestion setting. Send your message again.",
            )
        };
        let reopened = tokio::time::timeout(
            Duration::from_secs(90),
            reopen(cx, self.request.clone(), suggest, settings),
        )
        .await
        .map_err(|_| failed(Error::internal_error()))?
        .map_err(failed)?;
        self.suggesting = Some(suggest);
        Ok(reopened)
    }
}

pub(super) fn suggestions_off() -> v::Meta {
    [(
        "claudeCode".to_owned(),
        serde_json::json!({"options":{"promptSuggestions":false}}),
    )]
    .into_iter()
    .collect()
}

async fn reopen(
    cx: &Connection,
    mut request: v::ResumeSessionRequest,
    suggest: bool,
    settings: &[ConfigOption],
) -> Result<(Vec<ConfigOption>, Vec<v::AvailableCommand>), Error> {
    if !suggest {
        request.meta = Some(suggestions_off());
    }
    request.config_options = initial(settings)?;
    cx.request(v::CloseSessionRequest::new(request.session_id.clone()))
        .await?;
    let reply = cx.request(request).await?;
    let options = root_options(reply.config_options)?;
    verify(settings, &options)?;
    Ok((options, reply.available_commands))
}

pub(super) fn setting_value(
    value: String,
    boolean: bool,
) -> Result<v::SessionConfigOptionValue, Error> {
    Ok(if boolean {
        v::SessionConfigOptionValue::boolean(value.parse().map_err(|_| Error::invalid_params())?)
    } else {
        v::SessionConfigOptionValue::id(value)
    })
}

fn value<'a>(options: &'a [ConfigOption], id: &str) -> Option<&'a str> {
    options
        .iter()
        .find(|o| o.id == id)
        .map(|o| o.value.as_str())
}

pub(super) fn initial(
    settings: &[ConfigOption],
) -> Result<Vec<v::InitialSessionConfigOption>, Error> {
    // The model comes first because it decides which other settings exist. Setting
    // them one by one instead would announce approval modes the user never chose.
    let (model, rest): (Vec<_>, Vec<_>) = settings.iter().partition(|o| o.id == "model");
    model
        .into_iter()
        .chain(rest)
        .map(|o| {
            let value = setting_value(o.value.clone(), o.boolean)?;
            Ok(v::InitialSessionConfigOption::new(o.id.clone(), value))
        })
        .collect::<Result<_, Error>>()
}

pub(super) fn verify(settings: &[ConfigOption], options: &[ConfigOption]) -> Result<(), Error> {
    // Never continue with a different model or approval mode than the user sees.
    let same = |id| value(options, id) == value(settings, id);
    if super::super::setup::duplicate_modes(options) || !["model", "mode"].into_iter().all(same) {
        return Err(super::super::unsafe_mode());
    }
    Ok(())
}

// A resume reply can race a settings update from the newly opened agent.
// Confirm the live session before releasing the queue. Prefer the mode, since
// selecting a model again can reset dependent settings such as effort.
pub(super) async fn confirm_idle(
    cx: &Connection,
    id: &v::SessionId,
    expected: &[ConfigOption],
    initial: &mut Vec<ConfigOption>,
) -> Result<(), Error> {
    verify(expected, initial)?;
    let Some(option) = ["mode", "model"]
        .into_iter()
        .find_map(|key| expected.iter().find(|o| o.id == key))
    else {
        return Ok(());
    };
    let confirmed = super::set_config(
        cx,
        id,
        option.id.clone(),
        option.value.clone(),
        option.boolean,
    )
    .await?
    .ok_or_else(super::super::unsafe_mode)?;
    verify(expected, &confirmed)?;
    if initial
        .iter()
        .any(|o| value(&confirmed, &o.id) != Some(&o.value))
    {
        return Err(super::super::unsafe_mode());
    }
    *initial = confirmed;
    Ok(())
}

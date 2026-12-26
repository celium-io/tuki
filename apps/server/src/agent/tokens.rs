//! Schema 1.26 adds per-call counts. The 5.9 SDK pins schema 1.25, so keep
//! the forward-compatible wire additions here until its typed bindings catch up.
use super::Event;
use agent_client_protocol::{Error, JsonRpcNotification, JsonRpcRequest, v1::schema as acp};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tuki_protocol::Usage;

#[derive(Clone, Debug, Serialize, Deserialize, JsonRpcRequest)]
#[request(method="initialize",response=acp::InitializeResponse)]
#[serde(transparent)]
pub(super) struct Initialize(pub Value);

/// Only v1 requires an opt-in. V2 delivers token_usage without a client flag.
pub(super) fn advertise(init: acp::InitializeRequest) -> Result<Initialize, Error> {
    let mut params = serde_json::to_value(init).map_err(Error::into_internal_error)?;
    params["clientCapabilities"]["session"]["tokenUsage"] = json!({});
    Ok(Initialize(params))
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonRpcNotification)]
#[notification(method = "session/update")]
#[serde(transparent)]
pub(super) struct Notification(pub Value);

impl Notification {
    pub(super) fn event(mut self) -> Result<Event, Error> {
        // V1 has no typed catch-all variant. Keep vendor data inside a
        // separate envelope, even if it contains Tuki command field names.
        if self.0["update"]["sessionUpdate"]
            .as_str()
            .is_some_and(|name| name.starts_with('_'))
        {
            let owner = self.0["sessionId"]
                .as_str()
                .ok_or_else(Error::invalid_params)?
                .to_owned();
            let update = self.0["update"]
                .as_object_mut()
                .ok_or_else(Error::invalid_params)?;
            let name = serde_json::from_value(
                update
                    .remove("sessionUpdate")
                    .ok_or_else(Error::invalid_params)?,
            )?;
            return Ok(Event::Message(tuki_protocol::ServerMessage::Extension {
                owner,
                name,
                fields: std::mem::take(update),
            }));
        }
        if self.0["update"]["sessionUpdate"] == "usage_update" {
            let mut u = self.0["update"].take();
            let clear = u.get("cumulativeUsage").is_some_and(Value::is_null);
            let mut totals = u["cumulativeUsage"].take();
            // Some early adapters wrapped the aggregate counts in usage.
            if let Some(mut counts) = totals.get("usage").cloned().filter(Value::is_object) {
                if let Some(models) = totals.get("models") {
                    counts["models"] = models.clone();
                }
                totals = counts;
            }
            use tuki_protocol::{MetadataPatch, UsageField};
            let metadata = MetadataPatch::from_update(&u);
            let cleared: Vec<_> = [
                ("used", UsageField::Used),
                ("size", UsageField::Size),
                ("cost", UsageField::Cost),
            ]
            .into_iter()
            .filter_map(|(name, field)| u.get(name).is_some_and(Value::is_null).then_some(field))
            .collect();
            let mut usage: Usage =
                serde_json::from_value(u).map_err(|_| Error::invalid_params())?;
            usage.metadata = metadata;
            usage.cleared = (!cleared.is_empty()).then_some(cleared);
            usage.clear_cumulative = clear.then_some(true);
            usage.cumulative = serde_json::from_value::<Box<tuki_protocol::SessionTotals>>(totals)
                .ok()
                .filter(|t| t.counts.total_tokens.is_some());
            return Ok(Event::SessionUsage(
                serde_json::from_value(self.0["sessionId"].clone())
                    .map_err(|_| Error::invalid_params())?,
                usage,
            ));
        }
        if self.0["update"]["sessionUpdate"] == "token_usage" {
            return report(self.0);
        }
        serde_json::from_value(self.0)
            .map(Event::Update)
            .map_err(|_| Error::invalid_params())
    }
}
#[derive(Debug)]
pub(crate) struct Report {
    pub owner: String,
    pub model: Option<String>,
    pub usage: Usage,
}
pub(super) fn report(mut params: Value) -> Result<Event, Error> {
    let owner = params["sessionId"]
        .as_str()
        .ok_or_else(Error::invalid_params)?
        .to_owned();
    let update = &mut params["update"];
    let model = update["model"].as_str().map(str::to_owned);
    let mut usage: Usage =
        serde_json::from_value(update["usage"].take()).map_err(|_| Error::invalid_params())?;
    if usage.total_tokens.is_none() {
        return Err(Error::invalid_params());
    }
    usage.size = None;
    usage.used = None;
    usage.cost = None;
    Ok(Event::Tokens(Report {
        owner,
        model,
        usage,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cumulative_omission_clear_and_nested_totals_are_distinct() {
        let decode = |mut update: Value| {
            update["sessionUpdate"] = json!("usage_update");
            let Event::SessionUsage(_, usage) =
                Notification(json!({"sessionId":"root","update":update}))
                    .event()
                    .unwrap()
            else {
                panic!("missing usage")
            };
            usage
        };
        assert_eq!(decode(json!({"used":7})).clear_cumulative, None);
        assert_eq!(
            decode(json!({"cumulativeUsage":null})).clear_cumulative,
            Some(true)
        );
        let usage = decode(json!({"cumulativeUsage":{"usage":{"totalTokens":70},"models":null}}));
        assert_eq!(usage.cumulative.unwrap().counts.total_tokens, Some(70));
    }
}

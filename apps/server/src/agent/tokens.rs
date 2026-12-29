//! Read usage reports and vendor updates before the SDK's typed parser. V1 has
//! no catch-all variant and requires context counts that some agents omit.
use super::Event;
use agent_client_protocol::{Error, JsonRpcNotification, v2::schema as v};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tuki_protocol::{Cost, ModelTokens, SessionTotals, Usage, UsageField};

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
            let owner = owner(&self.0)?;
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
        match self.0["update"]["sessionUpdate"].as_str() {
            Some("usage_update") => return session_usage(self.0),
            Some("token_usage") => return report(self.0),
            _ => {}
        }
        serde_json::from_value(self.0)
            .map(Event::Update)
            .map_err(|_| Error::invalid_params())
    }
}

/// V2 describes every field as a patch, which also covers the v1 update.
fn session_usage(mut params: Value) -> Result<Event, Error> {
    let owner = owner(&params)?;
    let update = &mut params["update"];
    // Some early adapters wrapped the aggregate counts in usage.
    if let Some(totals) = update
        .get_mut("cumulativeUsage")
        .and_then(Value::as_object_mut)
        && let Some(Value::Object(counts)) = totals.remove("usage")
    {
        totals.extend(counts);
    }
    let u: v::UsageUpdate =
        serde_json::from_value(update.take()).map_err(|_| Error::invalid_params())?;
    let cleared: Vec<_> = [
        (u.used.is_null(), UsageField::Used),
        (u.size.is_null(), UsageField::Size),
        (u.cost.is_null(), UsageField::Cost),
    ]
    .into_iter()
    .filter_map(|(null, field)| null.then_some(field))
    .collect();
    let usage = Usage {
        cleared: (!cleared.is_empty()).then_some(cleared),
        clear_cumulative: u.cumulative_usage.is_null().then_some(true),
        cumulative: u.cumulative_usage.take().map(|totals| {
            Box::new(SessionTotals {
                counts: counts(totals.usage),
                models: totals.models.map(|models| {
                    models
                        .into_iter()
                        .map(|m| ModelTokens {
                            model: m.model,
                            usage: counts(m.usage),
                        })
                        .collect()
                }),
            })
        }),
        used: u.used.take(),
        size: u.size.take(),
        cost: u.cost.take().map(|cost| Cost {
            amount: cost.amount,
            currency: cost.currency,
        }),
        metadata: crate::updates::metadata(u.meta),
        ..Usage::default()
    };
    Ok(Event::SessionUsage(owner, usage))
}

fn owner(params: &Value) -> Result<String, Error> {
    params["sessionId"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(Error::invalid_params)
}

fn counts(usage: v::Usage) -> Usage {
    Usage {
        total_tokens: Some(usage.total_tokens),
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        thought_tokens: usage.thought_tokens,
        cached_read_tokens: usage.cached_read_tokens,
        cached_write_tokens: usage.cached_write_tokens,
        ..Usage::default()
    }
}

#[derive(Debug)]
pub(crate) struct Report {
    pub owner: String,
    pub model: Option<String>,
    pub usage: Usage,
}

/// Both versions share this shape. A report without a total is invalid.
fn report(mut params: Value) -> Result<Event, Error> {
    let owner = owner(&params)?;
    let report: v::TokenUsage =
        serde_json::from_value(params["update"].take()).map_err(|_| Error::invalid_params())?;
    Ok(Event::Tokens(Report {
        owner,
        model: report.model,
        usage: counts(report.usage),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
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
        let usage = decode(json!({"cost":null,"cumulativeUsage":{"inputTokens":5}}));
        assert_eq!(usage.cleared, Some(vec![UsageField::Cost]));
        assert_eq!((usage.cumulative, usage.clear_cumulative), (None, None));
    }

    #[test]
    fn a_call_report_needs_only_a_total() {
        let decode = |usage: Value| {
            Notification(json!({
                "sessionId":"root",
                "update":{"sessionUpdate":"token_usage","model":null,"usage":usage}
            }))
            .event()
        };
        let Event::Tokens(report) = decode(json!({"totalTokens":7,"inputTokens":null})).unwrap()
        else {
            panic!("missing report")
        };
        assert_eq!(report.owner, "root");
        assert_eq!(report.model, None);
        assert_eq!(report.usage.total_tokens, Some(7));
        assert_eq!(report.usage.input_tokens, None);
        assert!(decode(json!({"inputTokens":7})).is_err());
    }
}

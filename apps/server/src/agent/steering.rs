//! The steering extension is safe only when an idle agent leaves the input unconsumed.
//! A second v2 prompt may start a new turn, even after a local liveness check.
use super::{
    Connection, Duration, acp, oneshot,
    submission::{Receipt, Submission},
    timeout,
};
use agent_client_protocol::{
    Error, JsonRpcRequest, JsonRpcResponse, RequestCancellationHandle, v1::PreparedRequest, v2,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub(crate) type Confirmation = oneshot::Receiver<Result<(), &'static str>>;

pub(crate) struct Offer {
    pub turn: String,
    pub send: oneshot::Sender<Input>,
}

pub(crate) struct Input {
    pub denial: bool,
    pub ticket: Option<String>,
    pub turn: u64,
    pub text: String,
    pub reply: oneshot::Sender<Result<(), &'static str>>,
}

pub(super) fn supported(init: &acp::InitializeResponse) -> bool {
    let Some(info) = &init.agent_info else {
        return false;
    };
    let Some(meta) = &init.meta else { return false };
    if !meta.get("steering").is_some_and(|s| s["supported"] == true) {
        return false;
    }
    let Ok(version) = semver::Version::parse(&info.version) else {
        return false;
    };
    // The extension flag alone also covers adapters that start another turn
    // when idle, or interrupt the current tool call on injection.
    version.pre.is_empty()
        && match info.name.as_str() {
            "@agentclientprotocol/codex-acp" => version >= semver::Version::new(2, 4, 0),
            "@agentclientprotocol/claude-agent-acp" => version >= semver::Version::new(0, 117, 0),
            _ => false,
        }
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonRpcRequest)]
#[request(method = "_session/steering", response = Outcome)]
#[serde(rename_all = "camelCase")]
pub(super) struct Steer {
    session_id: acp::SessionId,
    prompt: Vec<acp::ContentBlock>,
    #[serde(rename = "_meta")]
    meta: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonRpcResponse)]
pub(super) struct Outcome {
    pub(super) outcome: String,
}

pub(super) struct CancelPending(pub(super) RequestCancellationHandle);

impl Drop for CancelPending {
    fn drop(&mut self) {
        // Ordered callbacks outlive their caller. Cancel a pending request on
        // timeout or turn end, as block_task does when dropped.
        let _ = self.0.cancel();
    }
}

// Register before sending. The SDK holds later messages until the caller
// drops release. Only wait for local work under this barrier, never more ACP.
pub(super) async fn ordered<T: Send + 'static>(
    request: PreparedRequest<T>,
) -> Result<(T, oneshot::Sender<()>), Error> {
    let _pending = CancelPending(request.cancellation_handle());
    let (send, receive) = oneshot::channel();
    let (release, done) = oneshot::channel();
    request.on_receiving_result(async move |result| {
        if send.send(result).is_ok() {
            let _ = done.await;
        }
        Ok(())
    })?;
    let result = receive.await.map_err(Error::into_internal_error)??;
    Ok((result, release))
}

pub(super) fn supported_v2(init: &v2::schema::InitializeResponse) -> bool {
    init.info.name == "@agentclientprotocol/codex-acp"
        && init
            .meta
            .as_ref()
            .is_some_and(|m| m.get("steering").is_some_and(|s| s["supported"] == true))
        && semver::Version::parse(&init.info.version).is_ok_and(|version| {
            version.pre.is_empty() && version >= semver::Version::new(2, 18, 0)
        })
}

pub(super) fn request(id: acp::SessionId, text: String) -> Steer {
    Steer {
        session_id: id,
        prompt: vec![acp::ContentBlock::Text(acp::TextContent::new(text))],
        meta: json!({"steering":{"idleBehavior":"promptRequired"}}),
    }
}

pub(super) async fn serve(cx: &Connection, id: &acp::SessionId, submission: Option<&Submission>) {
    if let Some(submission) = submission {
        let mut turn = uuid::Uuid::new_v4().to_string();
        loop {
            let (send, receive) = oneshot::channel();
            let offer = Offer {
                turn: turn.clone(),
                send,
            };
            if submission.record(Receipt::Steerable(offer)).await.is_err() {
                break;
            }
            let Ok(input) = receive.await else { break };
            if !input.denial && input.ticket.is_none() && input.reply.is_closed() {
                continue;
            }
            let request = request(id.clone(), input.text.clone());
            // Keep the parent prompt's elicitation scope active during this call.
            let reply = ordered(cx.peer.prepare_request(request));
            match timeout(Duration::from_secs(10), reply).await {
                Ok(Ok((result, release))) if result.outcome == "injected" => {
                    turn = uuid::Uuid::new_v4().to_string();
                    // TurnEnded must not reach the runtime before the save.
                    if submission.record(Receipt::Steered(input)).await.is_err() {
                        break;
                    }
                    drop(release);
                }
                Ok(Ok((result, release)))
                    if result.outcome == "promptRequired" || result.outcome == "failed" =>
                {
                    if submission.record(Receipt::Refused(input)).await.is_err() {
                        break;
                    }
                    drop(release);
                }
                _ => {
                    let _ = input.reply.send(Err("Delivery could not be confirmed. Check the conversation before sending again."));
                    break;
                }
            }
        }
    }
    std::future::pending().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn require_both_extension_and_non_interrupting_adapter() {
        let codex = "@agentclientprotocol/codex-acp";
        let claude = "@agentclientprotocol/claude-agent-acp";
        for (name, version, advertised, expected) in [
            (codex, "2.4.0", json!(true), true),
            (codex, "2.3.9", json!(true), false),
            (codex, "2.4.0-rc.1", json!(true), false),
            (codex, "latest", json!(true), false),
            (codex, "2.4.0", json!("true"), false),
            (claude, "0.116.9", json!(true), false),
            (claude, "0.117.0", json!(true), true),
            (claude, "0.120.0", json!(false), false),
            ("unknown", "9.0.0", json!(true), false),
        ] {
            let init = serde_json::from_value(json!({
                "protocolVersion": 1,
                "agentCapabilities": {},
                "agentInfo": { "name": name, "version": version },
                "_meta": { "steering": { "supported": advertised }, "unknown": true }
            }))
            .unwrap();
            assert_eq!(supported(&init), expected, "{name} {version}");
        }
    }
}

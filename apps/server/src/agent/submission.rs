//! V2 submission receipts stay inside the server. Only the workspace supports
//! recovery. Direct ACP clients still get a unique key for every new prompt.
use agent_client_protocol::{Error, ErrorCode, JsonRpcMessage, UntypedMessage, v2::schema as v};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, oneshot};

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct Pending {
    pub position: i64,
    pub key: String,
    pub session: String,
    digest: [u8; 32],
}

pub(crate) enum Receipt {
    Steerable(super::steering::Offer),
    Steered(super::steering::Input),
    Refused(super::steering::Input),
    // Local preflight failed. Leave any earlier delivery ticket intact.
    NotSent,
    ChangedSettings(i64),
    UnavailableFolder(i64),
    Sending(Pending),
    Accepted(String),
    Rejected,
    // A transmitted prompt was stopped before its acknowledgement.
    Cancelled,
}

pub(crate) type Delivery = (Receipt, oneshot::Sender<()>);

pub(crate) struct Submission {
    pub thread: String,
    pub position: i64,
    pub retry: Option<Pending>,
    pub receipts: mpsc::Sender<Delivery>,
}

impl Submission {
    // Persist the key before crossing the process boundary. Wait for the same
    // transaction when binding an acknowledgement, before forwarding any echo.
    pub async fn record(&self, receipt: Receipt) -> Result<(), Error> {
        let (saved, done) = oneshot::channel();
        self.receipts
            .send((receipt, saved))
            .await
            .map_err(|_| Error::internal_error())?;
        done.await.map_err(Error::into_internal_error)
    }
}

pub(super) async fn prepare(
    request: v::PromptRequest,
    submission: Option<&Submission>,
) -> Result<UntypedMessage, Error> {
    let retry = submission.and_then(|s| s.retry.as_ref());
    let key = retry.map_or_else(|| uuid::Uuid::new_v4().to_string(), |p| p.key.clone());
    let id = v::IdempotencyKey::new(key.clone()).map_err(|_| Error::invalid_params())?;
    let request = request.idempotency_key(id);
    if let Some(s) = submission {
        let digest =
            Sha256::digest(serde_json::to_vec(&request).map_err(Error::into_internal_error)?);
        let pending = Pending {
            position: s.position,
            key,
            session: request.session_id.to_string(),
            digest: digest.into(),
        };
        if retry.is_some_and(|original| original != &pending) {
            s.record(Receipt::NotSent).await?;
            return Err(Error::new(
                ErrorCode::INVALID_PARAMS,
                "This prompt or its session has changed. Check the session before sending again.",
            ));
        }
        s.record(Receipt::Sending(pending)).await?;
    }
    request.to_untyped_message()
}

// The SDK reports both malformed success payloads and rejected parameters as
// -32602. Decode PromptResponse only after checking the JSON-RPC envelope.
pub(super) async fn acknowledge(
    response: Result<serde_json::Value, Error>,
    submission: Option<&Submission>,
) -> Result<(), Error> {
    let value = match response {
        Ok(value) => value,
        Err(error) => {
            if !agent_client_protocol::is_connection_terminated(&error)
                && !agent_client_protocol::is_incoming_transport_closed(&error)
                && let Some(s) = submission
            {
                s.record(Receipt::Rejected).await?;
            }
            return Err(error);
        }
    };
    let response: v::PromptResponse = serde_json::from_value(value)?;
    let id = response.message_id.to_string();
    if id.trim().is_empty() {
        return Err(Error::invalid_params());
    }
    if let Some(s) = submission {
        s.record(Receipt::Accepted(id)).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(session: &str, text: &str) -> v::PromptRequest {
        let block = v::ContentBlock::Text(v::TextContent::new(text.to_owned()));
        v::PromptRequest::new(v::SessionId::new(session.to_owned()), vec![block])
    }

    #[tokio::test]
    async fn a_retry_cannot_change_the_original_request_or_session() {
        let (receipts, mut rx) = mpsc::channel(1);
        let mut submission = Submission {
            thread: "test".into(),
            position: 7,
            retry: None,
            receipts,
        };
        let (sent, pending) =
            tokio::join!(prepare(request("one", "first"), Some(&submission)), async {
                let (Receipt::Sending(pending), saved) = rx.recv().await.unwrap() else {
                    panic!("expected a pending receipt");
                };
                saved.send(()).unwrap();
                pending
            });
        assert_eq!(sent.unwrap().params["idempotencyKey"], pending.key);
        submission.retry = Some(pending);
        for changed in [request("one", "second"), request("two", "first")] {
            let (result, ()) = tokio::join!(prepare(changed, Some(&submission)), async {
                let (Receipt::NotSent, saved) = rx.recv().await.unwrap() else {
                    panic!("a changed retry must not be sent");
                };
                saved.send(()).unwrap();
            });
            assert_eq!(result.unwrap_err().code, ErrorCode::INVALID_PARAMS);
        }
    }
}

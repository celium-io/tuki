use super::*;

pub(super) async fn prompt(
    cx: &Connection,
    id: &acp::SessionId,
    blocks: Vec<acp::ContentBlock>,
    mut cancelled: oneshot::Receiver<()>,
    children: &mut mpsc::Receiver<String>,
    events: &mpsc::Sender<Event>,
    steering: Option<&submission::Submission>,
) -> Result<ServerMessage, Error> {
    let stopped = ServerMessage::TurnEnded {
        stop_reason: "cancelled".into(),
    };
    if cancelled.try_recv().is_ok() {
        return Ok(stopped);
    }
    let response = cx.scoped_request(
        acp::PromptRequest::new(id.clone(), blocks),
        Some(&id.0),
        steering.is_some(),
    );
    tokio::pin!(response);
    // This future belongs to one prompt. Dropping it closes both the viewer
    // grant and any outstanding request before another turn can begin.
    let mut steer = Box::pin(steering::serve(cx, id, steering));
    let result = loop {
        tokio::select! {
            biased;
            result = &mut response => break result,
            Some(child)=children.recv()=>cx.peer.send_notification(acp::CancelNotification::new(child))?,
            _ = &mut cancelled => {
                // Release any ordered steering callback before awaiting ACP.
                drop(steer);
                cx.peer.send_notification(acp::CancelNotification::new(id.clone()))?;
                // Wait for the provider to finish before allowing another prompt on this session.
                break match timeout(Duration::from_secs(5), response).await {
                    Ok(Err(_)) => return Ok(stopped),
                    Ok(reply) => reply,
                    Err(_) => return Err(Error::new(ErrorCode::INTERNAL_ERROR, "Agent ignored cancellation. Reconnect to continue.")),
                }
            }
            () = &mut steer => unreachable!(),
        }
    };
    let reply = match result {
        Ok(reply) => reply,
        Err(err) if err.code == ErrorCode::QUOTA_EXCEEDED => {
            return Ok(ServerMessage::QuotaExceeded {
                reset_at: err.data.and_then(|value| value.as_u64()),
                rejected: false,
            });
        }
        Err(err) => {
            return Ok(ServerMessage::Error {
                message: err.message,
            });
        }
    };
    if let Some(usage) = reply.usage {
        let report = ServerMessage::Usage(Usage {
            input_tokens: Some(usage.input_tokens),
            output_tokens: Some(usage.output_tokens),
            total_tokens: Some(usage.total_tokens),
            thought_tokens: usage.thought_tokens,
            cached_read_tokens: usage.cached_read_tokens,
            cached_write_tokens: usage.cached_write_tokens,
            ..Usage::default()
        });
        let _ = events.send(Event::Message(report)).await;
    }
    Ok(ServerMessage::TurnEnded {
        stop_reason: wire_name(reply.stop_reason),
    })
}

//! ACP can hold a prompt while it streams other state and output. Only
//! the user echo and turn completion depend on binding the receipt first.
use super::{Error, Incoming, mpsc, submission::Submission, v};
use std::collections::VecDeque;

pub(super) async fn confirm_rewind<T>(
    response: impl Future<Output = Result<Result<T, Error>, tokio::time::error::Elapsed>>,
) -> Result<(), Error> {
    response
        .await
        .map_err(|_| super::rewind_error())?
        .map_err(|_| super::rewind_error())?;
    Ok(())
}

pub(super) async fn response<F: Future + Unpin>(
    pending: &mut Option<(F, Option<Submission>)>,
) -> F::Output {
    let (response, _) = pending.as_mut().expect("pending prompt");
    response.await
}

pub(super) fn needs_receipt(update: &v::SessionUpdate) -> bool {
    matches!(
        update,
        v::SessionUpdate::UserMessage(_)
            | v::SessionUpdate::UserMessageChunk(_)
            | v::SessionUpdate::StateUpdate(v::StateUpdate::Idle(_))
    )
}

#[derive(Default)]
pub(super) struct Deferred {
    updates: VecDeque<Incoming>,
}

impl Deferred {
    pub(super) fn push(&mut self, n: v::UpdateSessionNotification) -> Result<(), Error> {
        if self.updates.len() >= 256 {
            return Err(Error::new(
                agent_client_protocol::ErrorCode::INTERNAL_ERROR,
                "Too many user updates before the agent acknowledged the prompt.",
            ));
        }
        self.updates.push_back(Incoming::Update(Box::new(n)));
        Ok(())
    }

    pub(super) async fn next(
        &mut self,
        rx: &mut mpsc::UnboundedReceiver<Incoming>,
        waiting: bool,
    ) -> Option<Incoming> {
        if !waiting && let Some(n) = self.updates.pop_front() {
            return Some(n);
        }
        rx.recv().await
    }
}

//! Queue responses with state updates. An ordered callback that waits for the
//! drive loop would block other replies (for example a tool cancellation).
use super::{Connection, Error, Incoming, Receipt, oneshot, submission::Submission, v};
use crate::agent::steering::{self, CancelPending, Input, Offer, Outcome};
use tokio::time::{Duration, Instant};

#[derive(Default)]
pub(super) struct Directions {
    pub owner: Option<Submission>,
    running: bool,
    turn: String,
    viewer: Option<oneshot::Receiver<Input>>,
    pending: Option<(Input, CancelPending, Instant)>,
}

impl Directions {
    pub fn state(&mut self, state: &v::StateUpdate) {
        self.running = matches!(state, v::StateUpdate::Running(_));
        if matches!(state, v::StateUpdate::Idle(_)) {
            *self = Self::default();
        } else if !self.running {
            self.viewer = None;
            if self.pending.is_none() {
                self.turn.clear();
            }
        }
    }

    pub async fn offer(&mut self) -> Result<(), Error> {
        if self.running
            && self.pending.is_none()
            && self.viewer.is_none()
            && let Some(owner) = &self.owner
        {
            if self.turn.is_empty() {
                self.turn = uuid::Uuid::new_v4().to_string();
            }
            let (send, receive) = oneshot::channel();
            owner
                .record(Receipt::Steerable(Offer {
                    turn: self.turn.clone(),
                    send,
                }))
                .await?;
            self.viewer = Some(receive);
        }
        Ok(())
    }

    pub fn waiting(&self) -> bool {
        self.viewer.is_some() || self.pending.is_some()
    }

    pub async fn next(&mut self) -> Option<Input> {
        if let Some(receiver) = &mut self.viewer {
            return receiver.await.ok();
        }
        tokio::time::sleep_until(self.pending.as_ref().expect("pending direction").2).await;
        None
    }

    pub fn send(
        &mut self,
        cx: &Connection,
        id: &v::SessionId,
        input: Option<Input>,
    ) -> Result<(), Error> {
        self.viewer = None;
        let Some(input) = input else {
            *self = Self::default();
            return Ok(());
        };
        if !input.denial && input.ticket.is_none() && input.reply.is_closed() {
            return Ok(());
        }
        let request = cx
            .peer
            .prepare_request(steering::request(id.to_string().into(), input.text.clone()));
        let incoming = cx.incoming.clone();
        let key = self.turn.clone();
        self.pending = Some((
            input,
            CancelPending(request.cancellation_handle()),
            Instant::now() + Duration::from_secs(10),
        ));
        request.on_receiving_result(async move |result| {
            let _ = incoming.send(Incoming::Direction(key, result));
            Ok(())
        })?;
        Ok(())
    }

    pub async fn confirm(
        &mut self,
        key: String,
        result: Result<Outcome, Error>,
    ) -> Result<(), Error> {
        if key != self.turn {
            return Ok(());
        }
        let Some((input, _, _)) = self.pending.take() else {
            return Ok(());
        };
        match result.as_ref().map(|r| r.outcome.as_str()) {
            Ok("injected") => {
                self.turn.clear();
                if let Some(owner) = &self.owner {
                    owner.record(Receipt::Steered(input)).await?;
                }
            }
            Ok("promptRequired" | "failed") => {
                if let Some(owner) = &self.owner {
                    owner.record(Receipt::Refused(input)).await?;
                }
            }
            _ => *self = Self::default(),
        }
        Ok(())
    }
}

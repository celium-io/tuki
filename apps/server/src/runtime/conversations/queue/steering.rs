use super::super::{
    Prompt, Result, Store, Thread, ThreadStatus, submission::DirectionOutcome, uuid,
};
use crate::agent::steering::Confirmation;
use tuki_protocol::SteeringDecision;

impl Thread {
    pub(in crate::runtime::conversations) fn require_free_queue(&self) -> Result<()> {
        if self.outbox.steering_id.is_some() {
            return Err("Check delivery of the direction before changing the queue.".into());
        }
        Ok(())
    }

    pub(in crate::runtime) fn plain_direction(prompt: &Prompt) -> bool {
        prompt.images.is_empty()
            && prompt.links.is_empty()
            && prompt.layout.is_none()
            && !prompt.text.trim().is_empty()
            && !prompt.text.trim_start().starts_with('/')
            && prompt.text.encode_utf16().count() <= 32000
    }

    pub(in crate::runtime) fn can_steer_item(&self, item: &super::super::QueuedPrompt) -> bool {
        Self::plain_direction(&item.prompt)
            && !self.owns_active_task(&item.id)
            && (item.next_model.is_none() || item.next_model == self.queued_selection())
    }

    pub(super) fn check_direction(&self, turn: &str) -> Result<()> {
        if self.steering_turn() != Some(turn)
            || self.direct_model_pending()
            || self.applying_model()
        {
            return Err("This turn is no longer available to steer.".into());
        }
        Ok(())
    }

    // Keep the item in its slot. A fresh revision invalidates every pre-reservation
    // action, including a second click that arrives after an explicit refusal.
    pub(super) fn reserve_direction(&mut self, index: usize) {
        let outbox = self.outbox_mut();
        let item = &mut outbox.queue[index];
        item.revision = Some(uuid());
        outbox.steering_id = Some(item.id.clone());
    }

    pub(in crate::runtime) async fn steer_queued(
        &mut self,
        store: &Store,
        turn: &str,
        id: &str,
        revision: Option<&str>,
    ) -> Result<Confirmation> {
        self.check_direction(turn)?;
        let index = self.queued_index(id, revision)?;
        if !self.can_steer_item(&self.outbox.queue[index]) {
            return Err("Only plain text for the current model can steer this turn.".into());
        }
        self.reserve_direction(index);
        if let Err(error) = self.save(store).await {
            self.outbox.steering_id = None;
            self.outbox.queue[index].revision = revision.map(str::to_owned);
            return Err(error);
        }
        self.send_reserved(index)
    }

    pub(super) fn send_reserved(&mut self, index: usize) -> Result<Confirmation> {
        let item = &self.outbox.queue[index];
        self.send_direction(item.prompt.text.clone(), item.revision.clone())
    }

    pub(in crate::runtime) fn steering_ticket(&self) -> Option<(usize, &str)> {
        let id = self.outbox.steering_id.as_ref()?;
        let index = self.outbox.queue.iter().position(|q| &q.id == id)?;
        Some((index, self.outbox.queue[index].revision.as_deref()?))
    }

    pub(in crate::runtime) fn awaiting_direction(&self) -> bool {
        matches!(
            self.chat.status,
            ThreadStatus::Working | ThreadStatus::Stopping
        )
    }

    pub(in crate::runtime) async fn resolve_steering(
        &mut self,
        store: &Store,
        ticket: &str,
        decision: SteeringDecision,
    ) -> Result<()> {
        if self.awaiting_direction() {
            return Err("Wait for the current turn to finish.".into());
        }
        let outcome = match decision {
            SteeringDecision::Discard => DirectionOutcome::Discard,
            SteeringDecision::KeepPaused => DirectionOutcome::KeepPaused,
        };
        self.finish_direction(store, ticket, outcome).await
    }

    pub(in crate::runtime::conversations) async fn finish_direction(
        &mut self,
        store: &Store,
        ticket: &str,
        outcome: DirectionOutcome,
    ) -> Result<()> {
        let (index, _) = self
            .steering_ticket()
            .filter(|(_, current)| *current == ticket)
            .ok_or("This direction is no longer awaiting a decision.")?;
        let id = self.outbox_mut().steering_id.take();
        let item = match outcome {
            DirectionOutcome::KeepPaused => {
                self.outbox.queue[index].revision = Some(uuid());
                None
            }
            DirectionOutcome::Delivered | DirectionOutcome::Discard => {
                self.outbox.queue.remove(index)
            }
        };
        let pause = !matches!(outcome, DirectionOutcome::Delivered);
        self.chat.paused = (pause || self.chat.paused) && !self.outbox.queue.is_empty();
        if let Err(error) = self.save(store).await {
            if let Some(item) = item {
                self.outbox.queue.insert(index, item);
            }
            self.outbox.queue[index].revision = Some(ticket.to_owned());
            self.outbox.steering_id = id;
            self.chat.paused = true;
            return Err(error);
        }
        Ok(())
    }

    pub(in crate::runtime) async fn clear_queue(
        &mut self,
        store: &Store,
        revision: &str,
    ) -> Result<()> {
        self.require_free_queue()?;
        if self.applying_model()
            || self.has_active_task()
            || self.queue_revision().as_deref() != Some(revision)
        {
            return Err("The queue changed. Review the waiting messages again.".into());
        }
        let queue = std::mem::take(&mut self.outbox_mut().queue);
        let paused = std::mem::take(&mut self.chat.paused);
        if let Err(error) = self.save(store).await {
            self.outbox.queue = queue;
            self.chat.paused = paused;
            return Err(error);
        }
        self.continue_initial_access();
        Ok(())
    }
}

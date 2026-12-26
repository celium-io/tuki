//! A Chrome DevTools Protocol connection over any message transport.
//!
//! The same framing serves a real Chromium and the desktop relay, which routes
//! `sessionId` to the matching Electron tab and adds a few `Tuki.*` methods.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc, oneshot};

/// Longest wait for any single CDP reply. Navigation replies arrive at commit,
/// so even slow pages answer well within this.
const CALL_TIMEOUT: Duration = Duration::from_secs(30);

/// Synthetic event sent once when the transport closes.
pub const CLOSED: &str = "Tuki.connectionClosed";

/// An event from the browser, tagged with the session it belongs to.
#[derive(Debug, Clone)]
pub struct Event {
    pub session: Option<String>,
    pub method: String,
    pub params: Value,
}

type Pending = Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>;

// A revoked tool or timed-out JS promise may never receive a CDP reply.
struct PendingCall<'a>(&'a Pending, u64);

impl Drop for PendingCall<'_> {
    fn drop(&mut self) {
        self.0.lock().expect("lock poisoned").remove(&self.1);
    }
}

/// A cheap, cloneable handle to one CDP connection.
#[derive(Clone)]
pub struct Cdp {
    out: mpsc::UnboundedSender<String>,
    next: Arc<AtomicU64>,
    pending: Arc<Pending>,
    events: broadcast::Sender<Arc<Event>>,
}

impl Cdp {
    /// Returns the connection and the receiver of outgoing messages the
    /// transport must deliver. Feed incoming text to [`Cdp::receive`].
    pub fn new() -> (Self, mpsc::UnboundedReceiver<String>) {
        let (out, outgoing) = mpsc::unbounded_channel();
        let (events, _) = broadcast::channel(1024);
        let cdp = Self {
            out,
            next: Arc::new(AtomicU64::new(1)),
            pending: Arc::default(),
            events,
        };
        (cdp, outgoing)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Arc<Event>> {
        self.events.subscribe()
    }

    /// True once the transport has gone away.
    pub fn is_closed(&self) -> bool {
        self.out.is_closed()
    }

    /// Sends a command and waits for its result.
    pub async fn call(
        &self,
        session: Option<&str>,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let mut message = json!({ "id": id, "method": method, "params": params });
        if let Some(session) = session {
            message["sessionId"] = session.into();
        }
        tracing::trace!(%method, session, id, "CDP command");
        let (done, result) = oneshot::channel();
        self.pending.lock().expect("lock poisoned").insert(id, done);
        let _pending = PendingCall(&self.pending, id);
        if self.out.send(message.to_string()).is_err() {
            return Err("The browser is not running.".into());
        }
        match tokio::time::timeout(CALL_TIMEOUT, result).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("The browser closed during the request.".into()),
            Err(_) => Err(format!("The browser did not answer {method} in time.")),
        }
    }

    /// Sends a command without waiting. Errors are only logged.
    pub fn send(&self, session: Option<&str>, method: &str, params: Value) {
        let cdp = self.clone();
        let session = session.map(str::to_owned);
        let method = method.to_owned();
        tokio::spawn(async move {
            if let Err(error) = cdp.call(session.as_deref(), &method, params).await {
                tracing::debug!(%method, %error, "CDP command failed");
            }
        });
    }

    /// Handles one message from the transport.
    pub fn receive(&self, text: &str) {
        let Ok(mut message) = serde_json::from_str::<Value>(text) else {
            tracing::warn!("ignoring malformed CDP message");
            return;
        };
        if let Some(id) = message.get("id").and_then(Value::as_u64) {
            let Some(done) = self.pending.lock().expect("lock poisoned").remove(&id) else {
                return;
            };
            let result = match message.get_mut("error") {
                Some(error) => Err(error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("The browser rejected the request.")
                    .to_owned()),
                None => Ok(message
                    .get_mut("result")
                    .map(Value::take)
                    .unwrap_or(Value::Null)),
            };
            let _ = done.send(result);
        } else if let Some(method) = message.get("method").and_then(Value::as_str) {
            tracing::trace!(%method, "CDP event");
            let event = Event {
                session: message
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                method: method.to_owned(),
                params: message
                    .get_mut("params")
                    .map(Value::take)
                    .unwrap_or(Value::Null),
            };
            // No subscribers simply means nobody needs this event.
            let _ = self.events.send(Arc::new(event));
        }
    }

    /// Fails every pending call. The transport calls this when it closes.
    pub fn close(&self) {
        for (_, done) in self.pending.lock().expect("lock poisoned").drain() {
            let _ = done.send(Err("The browser connection closed.".into()));
        }
        let _ = self.events.send(Arc::new(Event {
            session: None,
            method: CLOSED.into(),
            params: Value::Null,
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancelled_calls_do_not_retain_a_pending_reply() {
        let (cdp, mut messages) = Cdp::new();
        let mut pending = Box::pin(cdp.call(Some("tab"), "Runtime.evaluate", json!({})));
        tokio::select! {
            _ = &mut pending => panic!("no reply has been sent"),
            Some(_) = messages.recv() => {}
        }
        drop(pending);
        assert!(cdp.pending.lock().unwrap().is_empty());
    }
}

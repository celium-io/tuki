//! Names what went wrong in Tuki's own words. The agent's wording stays private.
use agent_client_protocol::{Error, ErrorCode};
use tuki_protocol::{FailureKind, ServerMessage};

pub(super) const INCOMPATIBLE: &str = "This version of the agent does not work with this version of Tuki. Update the agent in Settings > Agent Providers, or update Tuki.";
pub(super) const DISCONNECTED: &str = "The agent stopped unexpectedly.";
pub(super) const UNRESPONSIVE: &str = "The agent did not stop when asked, so Tuki ended it.";
const SIGN_IN: &str = "This agent needs you to sign in before it can answer.";

pub(super) fn incompatible() -> Error {
    Error::new(ErrorCode::INVALID_REQUEST, INCOMPATIBLE)
}

// Only local validation attaches this marker. request_error strips adapter data.
pub(super) fn session_setup(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::INVALID_PARAMS, message.into()).data(serde_json::json!("sessionSetup"))
}

pub(super) fn mcp(index: usize, problem: &str) -> Error {
    session_setup(format!("MCP server {}: {problem}", index + 1))
}

/// An agent can refuse every version Tuki offers, or answer with a newer one.
/// The SDK reports the second case only in the error's data.
pub(super) fn initialize(error: Error) -> Error {
    let newer = error
        .data
        .as_ref()
        .and_then(|data| data.as_str())
        .is_some_and(|text| text.starts_with("unsupported ACP protocol version"));
    if newer || i32::from(error.code) == -32022 {
        incompatible()
    } else {
        super::request_error(error, None)
    }
}

/// The SDK reports the process exit code only in its own error's data. An
/// agent's reply never carries data this far, because `request_error` drops it.
fn exited(error: &Error) -> bool {
    error
        .data
        .as_ref()
        .and_then(|data| data.as_str())
        .is_some_and(|text| text.starts_with("Process exited with"))
}

/// Describe a failure without the stage it happened in. The conversation adds that.
pub(crate) fn message(error: &Error) -> ServerMessage {
    let code = i32::from(error.code);
    let (kind, message) = if error.code == ErrorCode::AUTH_REQUIRED {
        (FailureKind::SignIn, SIGN_IN.into())
    } else if error.code == ErrorCode::INVALID_PARAMS
        && error.data.as_ref().and_then(|data| data.as_str()) == Some("sessionSetup")
    {
        (FailureKind::SessionSetup, error.message.clone())
    } else if agent_client_protocol::is_connection_terminated(error)
        || agent_client_protocol::is_incoming_transport_closed(error)
        || exited(error)
    {
        (FailureKind::Stopped, DISCONNECTED.into())
    } else {
        match error.message.as_str() {
            INCOMPATIBLE => (FailureKind::Incompatible, INCOMPATIBLE.into()),
            DISCONNECTED => (FailureKind::Stopped, DISCONNECTED.into()),
            UNRESPONSIVE => (FailureKind::Unresponsive, UNRESPONSIVE.into()),
            text if text == error.code.to_string() => (
                FailureKind::Rejected,
                format!("The agent reported a problem (error {code})."),
            ),
            text => (FailureKind::Other, text.to_owned()),
        }
    };
    ServerMessage::Error {
        message,
        kind,
        code: (kind == FailureKind::Rejected).then_some(code),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(error: Error) -> (FailureKind, String, Option<i32>) {
        let ServerMessage::Error {
            message,
            kind,
            code,
        } = message(&error)
        else {
            panic!("expected an error");
        };
        (kind, message, code)
    }

    #[test]
    fn only_local_validation_can_offer_session_setup() {
        let local = mcp(1, "Use a unique name.");
        let (kind, text, _) = read(local);
        assert_eq!(kind, FailureKind::SessionSetup);
        assert_eq!(text, "MCP server 2: Use a unique name.");
        let forged = session_setup("private server details");
        let (kind, text, _) = read(super::super::request_error(forged, None));
        assert_eq!(kind, FailureKind::Rejected);
        assert!(!text.contains("private"));
    }

    #[test]
    fn a_wrapped_sign_in_error_still_asks_for_sign_in() {
        let refused = super::super::request_error(
            Error::new(ErrorCode::AUTH_REQUIRED, "private token"),
            None,
        );
        let (kind, text, _) = read(super::super::resume_failed(refused));
        assert_eq!(kind, FailureKind::SignIn);
        assert_eq!(text, SIGN_IN);
    }

    #[test]
    fn only_the_sdk_can_report_that_the_agent_exited() {
        let error = || Error::internal_error().data("Process exited with exit code: 3: private");
        let (kind, text, _) = read(error());
        assert_eq!(kind, FailureKind::Stopped);
        assert_eq!(text, DISCONNECTED);
        let (kind, ..) = read(super::super::request_error(error(), None));
        assert_eq!(kind, FailureKind::Rejected);
    }

    #[test]
    fn a_code_is_named_without_the_agents_wording() {
        let error = super::super::request_error(
            Error::new(ErrorCode::INTERNAL_ERROR, "private text"),
            None,
        );
        let (kind, text, code) = read(error);
        assert_eq!((kind, code), (FailureKind::Rejected, Some(-32603)));
        assert_eq!(text, "The agent reported a problem (error -32603).");
    }
}

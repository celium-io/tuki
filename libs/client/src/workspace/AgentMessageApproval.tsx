import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import type { AgentMessageRequest } from "@tuki/protocol";
import { useHost } from "../host/host";
import "./agent-message.css";

export function AgentMessageApproval({
  threadId,
  request,
}: {
  threadId: string;
  request: AgentMessageRequest;
}) {
  const host = useHost();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function answer(approve: boolean) {
    setBusy(true);
    setError("");
    try {
      await host.platform.remote.request({
        type: "answerAgentMessage",
        threadId,
        requestId: request.requestId,
        approve,
      });
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }
  return (
    <div className="error-strip">
      <Dialog.Root>
        The agent wants to message another thread.
        <Dialog.Trigger className="soft-btn">Review message</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="shade" />
          <Dialog.Content className="dialog message-review" onKeyDown={(e) => e.stopPropagation()}>
            <Dialog.Title>
              Send to <bdi>{request.title || request.targetId}</bdi>?
            </Dialog.Title>
            <Dialog.Description>
              This starts a turn with <bdi>{request.provider}</bdi> in thread{" "}
              <bdi>{request.targetId}</bdi>. The request expires after 45 seconds.
            </Dialog.Description>
            <div
              className="message-review-body"
              tabIndex={0}
              role="region"
              aria-label="Message and attachments"
            >
              <p dir="auto">{request.message}</p>
              {request.attachments.length > 0 && (
                <ol>
                  {request.attachments.map((file, i) => (
                    <li key={i}>
                      <bdi>{file}</bdi>
                    </li>
                  ))}
                </ol>
              )}
              {request.outputSchema && (
                <details>
                  <summary>Requested result format</summary>
                  <pre>{request.outputSchema}</pre>
                </details>
              )}
            </div>
            {error && <div role="alert">{error}</div>}
            <div className="message-review-actions">
              <button className="soft-btn" disabled={busy} onClick={() => void answer(false)}>
                Decline
              </button>
              <button className="primary-btn" disabled={busy} onClick={() => void answer(true)}>
                Send once
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

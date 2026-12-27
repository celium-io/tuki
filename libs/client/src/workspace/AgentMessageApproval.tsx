import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import type { AgentMessageRequest } from "@tuki/protocol";
import { useReply } from "../chat/useReply";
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
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState("");
  const { send, disabled, notice } = useReply((cause) => setError(String(cause)));
  function answer(approve: boolean) {
    if (answered) return;
    void send(async () => {
      setError("");
      await host.platform.remote.request({
        type: "answerAgentMessage",
        threadId,
        requestId: request.requestId,
        approve,
      });
      setAnswered(true);
    });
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
            {notice ? <div role="status">{notice}</div> : error && <div role="alert">{error}</div>}
            <div className="message-review-actions">
              <button
                className="soft-btn"
                disabled={disabled || answered}
                onClick={() => answer(false)}
              >
                Decline
              </button>
              <button
                className="primary-btn"
                disabled={disabled || answered}
                onClick={() => answer(true)}
              >
                Send once
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

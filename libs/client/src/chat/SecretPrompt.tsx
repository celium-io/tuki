import { useEffect, useRef, useState } from "react";
import { LockKeyhole } from "lucide-react";
import type { SecretRequest } from "@tuki/protocol";
import type { Thread } from "./history";
import { useHost } from "../host/host";
import { useProviderName } from "../agents/agents";

interface Props {
  thread: Pick<Thread, "id" | "provider">;
  request: SecretRequest;
}

// The input is deliberately uncontrolled. Never copy its value to a draft,
// Zustand, a transcript entry or a command that can be retried on reconnect.
export function SecretPrompt({ thread, request }: Props) {
  const host = useHost();
  const providerName = useProviderName();
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(() => Date.now() >= request.expiresAt);
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), request.expiresAt - Date.now());
    return () => clearTimeout(timer);
  }, [request.expiresAt]);

  async function reply(share: boolean) {
    const field = input.current;
    if (!field || sending || Date.now() >= request.expiresAt) return;
    const { requestId } = request;
    const threadId = thread.id;
    const value = share ? field.value : "";
    field.value = "";
    setSending(true);
    setFailed(false);
    try {
      await host.platform.remote.request(
        share
          ? { type: "answerSecret", threadId, requestId, value }
          : { type: "declineSecret", threadId, requestId },
      );
    } catch {
      // Never render raw errors from the credential transport.
      setSending(false);
      setFailed(true);
    }
  }

  if (expired)
    return (
      <div className="approval secret-prompt" role="status">
        Credential request expired.
      </div>
    );
  return (
    <form
      className="approval question secret-prompt"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void reply(true);
      }}
    >
      <strong>
        <LockKeyhole aria-hidden />
        {providerName(thread.provider)} requests a credential
      </strong>
      <p>{request.reason}</p>
      <small>
        Tuki keeps this submission out of chat history. The agent or a command it runs can retrieve
        the value once within 60 seconds and could then save or expose it. Only share with an agent
        you trust.
      </small>
      <label>
        {request.label}
        <input
          ref={input}
          type="password"
          required
          disabled={sending}
          autoComplete="off"
          maxLength={8192}
        />
      </label>
      {failed && (
        <p role="alert">Could not confirm delivery. Check the connection and request status.</p>
      )}
      <div className="row">
        <button
          className="soft-btn"
          type="button"
          disabled={sending}
          onClick={() => void reply(false)}
        >
          Decline
        </button>
        <button className="soft-btn approve" type="submit" disabled={sending}>
          Share once
        </button>
      </div>
    </form>
  );
}

import { useState } from "react";
import { useHost } from "../host/host";
import { useChats } from "./state";

// The card is keyed by request ID. A lost acknowledgement must never cause
// this viewer to repeat a decision or report it against the next request.
export function useReply(reportError?: (cause: unknown) => void) {
  const host = useHost();
  const offline = useChats((state) => state.disconnected);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function send(reply: () => void | Promise<unknown>) {
    if (pending || host.chats.getState().disconnected) return;
    setPending(true);
    setError("");
    try {
      await reply();
    } catch (cause) {
      if (host.chats.getState().disconnected)
        setError("Delivery unconfirmed. Check the request after reconnecting.");
      else (reportError ?? host.report)(cause);
    } finally {
      setPending(false);
    }
  }
  const notice =
    error || (offline ? "Offline. Wait for reconnection to answer." : pending ? "Sending…" : "");
  return { send, disabled: offline || pending, notice };
}

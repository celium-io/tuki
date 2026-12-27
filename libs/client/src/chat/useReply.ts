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
      // On a paired connection the reply can arrive well before the
      // replacement view. Keep the card locked until that view removes it.
      if (!host.platform?.phone) setPending(false);
    } catch (cause) {
      if (host.chats.getState().disconnected)
        setError("Delivery unconfirmed. Check the request after reconnecting.");
      else if (reportError) reportError(cause);
      else setError(String(cause));
      setPending(false);
    }
  }
  const notice =
    error || (offline ? "Offline. Wait for reconnection to answer." : pending ? "Sending…" : "");
  return { send, disabled: offline || pending, notice };
}

import { useState } from "react";
import { useStore } from "zustand";
import { replyState } from "./questionDrafts";
import { useHost } from "../host/host";
import { useChats } from "./state";

// The card is keyed by request ID. A lost acknowledgement must never cause
// this viewer to repeat a decision or report it against the next request.
export function useReply(
  reportError?: (cause: unknown) => void,
  shared?: ReturnType<typeof replyState>,
) {
  const host = useHost();
  const offline = useChats((state) => state.disconnected);
  const [state] = useState(() => shared ?? replyState());
  const { pending, error } = useStore(state);
  async function send(reply: () => void | Promise<unknown>) {
    if (state.getState().pending || host.chats.getState().disconnected) return;
    state.setState({ pending: true, error: "" });
    try {
      await reply();
      // A reply may precede the replacement view. Keep live question drafts
      // locked even if the user leaves and reopens the thread in between.
      if (!shared && !host.platform?.phone) state.setState({ pending: false });
    } catch (cause) {
      if (host.chats.getState().disconnected)
        state.setState({ error: "Delivery unconfirmed. Check the request after reconnecting." });
      else if (reportError) reportError(cause);
      else state.setState({ error: String(cause) });
      state.setState({ pending: false });
    }
  }
  const notice =
    error || (offline ? "Offline. Wait for reconnection to answer." : pending ? "Sending…" : "");
  return { send, disabled: offline || pending, pending, notice };
}

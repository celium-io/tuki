import type { Host } from "../host/host";
import { chatActions } from "../chat/store";
import { clearSelection } from "../transport/transport";

// A notification can arrive while the phone is unlocking or rebuilding its socket.
// Resolve it against the next complete view, never the suspended workspace.
export function phoneNavigation(host: Host, source: "pair" | "resume", pending?: string) {
  const { selectThread } = chatActions(host);
  if (source === "pair") {
    clearSelection();
    pending = undefined;
  }
  let started = false;
  function connected() {
    started = true;
    const id = pending;
    pending = undefined;
    if (id && Object.hasOwn(host.chats.getState().threads, id)) void selectThread(id);
  }
  return {
    connected,
    follow(id: string) {
      pending = id;
      if (started && !host.chats.getState().disconnected) connected();
    },
    clear() {
      pending = undefined;
      started = false;
    },
  };
}

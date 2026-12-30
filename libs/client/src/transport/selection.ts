import { hostKey, type Host } from "../host/host";

// Remembering a selection is optional. A blocked or full browser store must
// never interrupt the socket handshake or leave a new snapshot half-applied.
export function savedSelection(
  host: Host,
  store: "sessionStorage" | "localStorage",
  id?: string | null,
) {
  try {
    const storage = store === "sessionStorage" ? sessionStorage : window.localStorage;
    const key = hostKey(host, store === "sessionStorage" ? "lastThread" : "tuki.selectedThread");
    if (id === undefined) return storage?.getItem(key);
    if (id === null) storage?.removeItem(key);
    else storage?.setItem(key, id);
  } catch {
    // The server can still select a saved conversation.
  }
}

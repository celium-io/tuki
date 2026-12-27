import type { State } from "../model/state";
import { perHost } from "./host.ts";

export function canRevisit(state: State, id: string) {
  const thread = state.threads[id];
  return !!thread && !thread.archived && !thread.transient && !thread.sideChat;
}

// The workspace remounts on a host switch. A new pairing gets a new Host.
export const visits = perHost(() => {
  let recent: string[] = [];
  let last: string | undefined;
  let fallback: string | undefined;
  let requested: string | undefined;
  function navigating(id?: string) {
    requested = id;
  }
  function visit(state: State) {
    const { selected } = state;
    if (!selected || state.disconnected || !state.chats[selected]) return;
    // After removal the server picks the latest active thread for this viewer.
    if (last !== selected) {
      fallback = last && requested !== selected && !canRevisit(state, last) ? selected : undefined;
      requested = undefined;
    }
    last = canRevisit(state, selected) ? selected : undefined;
    if (selected === fallback) return;
    if (!last && !state.threads[selected]?.transient) return;
    // A new composer can become a saved thread just as we leave it.
    recent = [selected, ...recent.filter((id) => id !== selected && canRevisit(state, id))].slice(
      0,
      10,
    );
  }
  function choices(state: State) {
    return recent.filter((id) => id !== state.selected && canRevisit(state, id));
  }
  return { visit, choices, navigating };
});

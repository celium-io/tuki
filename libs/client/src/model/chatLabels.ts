import type { Thread } from "./model";

export const panelTools = {
  details: "Thread details",
  timeline: "Timeline",
  files: "Files",
  changes: "Changes",
  browser: "Browser",
  terminal: "Terminal",
};
const actions = new Set([...Object.values(panelTools), "New side chat", "Project actions"]);

type Summary = Pick<Thread, "title" | "sideChat" | "archived">;

export function chatTitle(t: Summary) {
  return t.sideChat && t.title === "New thread" ? "Side chat" : t.title;
}

function distinctLabels(
  entries: Iterable<readonly [string, Summary]>,
  reserved: ReadonlySet<string>,
  sideOnly: boolean,
) {
  const groups = new Map<string, string[]>();
  for (const [id, t] of entries) {
    if (t.archived || (sideOnly && !t.sideChat)) continue;
    const name = chatTitle(t);
    const group = groups.get(name);
    if (group) group.push(id);
    else groups.set(name, [id]);
  }
  const labels = new Map<string, string>();
  for (const [name, ids] of groups) {
    if (ids.length === 1 && !reserved.has(name)) {
      labels.set(ids[0]!, name);
      continue;
    }
    // Put the code first so it survives truncation. A literal title can look like a code.
    let length = 4;
    while (new Set(ids.map((id) => id.slice(0, length))).size < ids.length) length++;
    for (const id of ids) {
      let label = "#" + id.slice(0, length) + " " + name;
      while (groups.has(label) || reserved.has(label)) label = "#" + label;
      labels.set(id, label);
    }
  }
  return labels;
}

// Use all live side chats visible on this host, before filtering by parent,
// waiting state, answer availability or search. No draft belongs in a label.
export function sideChatLabels(threads: Iterable<[string, Summary]>) {
  return distinctLabels(threads, actions, true);
}

export function conversationTitle(threads: Record<string, Thread>, thread: Thread) {
  if (!thread.sideChat || thread.archived) return thread.title;
  return sideChatLabels(Object.entries(threads)).get(thread.id) ?? chatTitle(thread);
}

// Opening an ordinary thread beside a side chat must not change the side chat's code.
export function panelLabels(threads: Record<string, Thread>, tabs: string[]) {
  const labels = sideChatLabels(Object.entries(threads));
  const others = [...new Set(tabs)].filter((id) => Object.hasOwn(threads, id) && !labels.has(id));
  if (others.length) {
    const reserved = new Set([...actions, ...labels.values()]);
    const entries = others.map((id) => [id, threads[id]!] as const);
    for (const [id, label] of distinctLabels(entries, reserved, false)) labels.set(id, label);
  }
  return labels;
}

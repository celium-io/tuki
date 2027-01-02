import type { Thread } from "../model/model";
import type { State, ChatWarning, WarningSource } from "../model/state";
import { entryAt } from "../model/transcript.ts";
import { hostKey, perHost, type Host } from "./host.ts";

// Older saved rows lack the reporting account. Recognize only known startup
// advisories there. An actual approval transition must always get a new row.
function warningIdentity(thread: Thread, source: WarningSource) {
  const { provider, id } = thread;
  if (source.kind === "limit") return [provider, id, "limit", source.id];
  if (source.kind === "failure") return [provider, id, "failure", source.id, source.message];
  const e = source.entry;
  if (e.noticeProvider || e.text.startsWith("[warning] "))
    return [e.noticeProvider ?? provider, "advisory", e.text];
  return [provider, id, "notice", e.position, e.time, e.text];
}

const storageKey = (host: Host) => hostKey(host, "tuki.warning.chat");
const digestPattern = /^[a-f0-9]{64}$/;
const memory = perHost(() => ({ ids: new Set<string>(), unavailable: false }));
function dismissed(host: Host) {
  const local = memory(host);
  if (local.unavailable || !globalThis.crypto?.subtle) return local.ids;
  try {
    // A different window may have acknowledged another warning since our last read.
    const saved = window.localStorage.getItem(storageKey(host));
    const stored: unknown = JSON.parse(saved ?? "[]");
    const ids = new Set<string>();
    if (Array.isArray(stored))
      for (const id of stored.slice(-256))
        if (typeof id === "string" && digestPattern.test(id)) ids.add(id);
    local.ids = ids;
  } catch {
    // A private viewer may have no persistent storage.
  }
  return local.ids;
}

function remember(host: Host, id: string, quiet: boolean) {
  const ids = dismissed(host);
  ids.delete(id);
  if (quiet) ids.add(id);
  if (ids.size > 256) ids.delete(ids.values().next().value!);
  if (!digestPattern.test(id)) {
    memory(host).unavailable = true;
    return;
  }
  try {
    // Never persist messages, account names, project paths or session identifiers.
    window.localStorage.setItem(
      storageKey(host),
      JSON.stringify([...ids].filter((key) => digestPattern.test(key))),
    );
  } catch {
    // Still quiet in this viewer.
    memory(host).unavailable = true;
  }
}

export async function warningId(thread: Thread, source: WarningSource) {
  const value = JSON.stringify(warningIdentity(thread, source));
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  } catch {
    // Insecure browser origins can only acknowledge in memory.
    return value;
  }
}

export function reportChatWarning(host: Host, thread: Thread, source: WarningSource, id: string) {
  const { chatWarnings = [] } = host.chats.getState();
  const message = source.kind === "notice" ? source.entry.text : source.message;
  const warning = {
    threadId: thread.id,
    provider: thread.provider,
    source,
    message,
    id,
    acknowledged: dismissed(host).has(id),
  };
  const previous = chatWarnings.find((w) => w.id === id);
  if (
    previous &&
    previous.message === message &&
    previous.threadId === thread.id &&
    (previous.source.kind !== "notice" ||
      source.kind !== "notice" ||
      (previous.source.entry.position === source.entry.position &&
        previous.source.entry.time === source.entry.time))
  )
    return;
  host.chats.setState({
    chatWarnings: [...chatWarnings.filter((w) => w.id !== id).slice(-255), warning],
  });
}

export function setChatAcknowledged(host: Host, warning: ChatWarning, acknowledged: boolean) {
  const { chatWarnings } = host.chats.getState();
  if (!chatWarnings?.includes(warning)) return;
  remember(host, warning.id, acknowledged);
  host.chats.setState({
    chatWarnings: chatWarnings.map((w) => (w === warning ? { ...w, acknowledged } : w)),
  });
}

// Selected chats are replaced on navigation. Only the server's thread list
// confirms removal, and only a replacement window can establish a rewind.
export function currentChatWarnings(host: Host, threads: State["threads"], chats: State["chats"]) {
  const { chatWarnings } = host.chats.getState();
  if (!chatWarnings?.length) return chatWarnings;
  const current = chatWarnings.filter((w) => {
    const thread = threads[w.threadId];
    if (!thread || thread.archived || thread.provider !== w.provider) return false;
    const source = w.source;
    if (source.kind === "limit")
      return thread.quotaPause?.id === source.id && !thread.quotaPause.handoff;
    if (source.kind === "failure") {
      if (thread.agentFailure?.text === w.message && thread.agentFailure.id === source.id)
        return true;
      if (w.acknowledged) remember(host, w.id, false);
      return false;
    }
    const chat = chats[w.threadId];
    if (!chat) return true;
    const { position, time, text } = source.entry;
    const row = entryAt(chat.entries, position);
    return row?.type === "notice" && row.time === time && row.text === text;
  });
  return current.length === chatWarnings.length ? chatWarnings : current;
}

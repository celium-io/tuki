import { useEffect, useEffectEvent, useState, type KeyboardEvent } from "react";
import { perHost, useHost } from "../host/host";
import { delegationNotice, type Thread, type UserPrompt } from "./history";
import { useChatActions, useChats, type Conversation } from "./store";

// Cleared text belongs only to this window. Never put it in a snapshot or on disk.
const cleared = perHost(() => new Map<string, string>());
type Recall = {
  id: string;
  generation: Thread["draftGeneration"];
  text: string;
  entry?: UserPrompt;
  before?: number;
};

export function usePromptHistory(source: Thread, chat: Conversation, visible: boolean) {
  const host = useHost();
  const { setDraft, loadHistory } = useChatActions();
  const { id, draftGeneration: generation } = source;
  const [cursor, setCursor] = useState<Recall>();
  const last = cleared(host);
  const disconnected = useChats((state) => state.disconnected);
  const allowed = visible && !source.draft && !chat.images.length && !source.archived;
  const position = cursor?.entry?.position;
  const index =
    position !== undefined
      ? chat.entries.findLastIndex((e) => e.position === position)
      : chat.entries.length;
  const row = chat.entries[index];
  const active =
    allowed &&
    !(cursor?.before && disconnected) &&
    cursor?.id === id &&
    cursor.generation === generation &&
    (!cursor.entry ||
      (row?.type === "user" && row.time === cursor.entry.time && row.text === cursor.text))
      ? cursor
      : undefined;
  if (cursor && !active) setCursor(undefined);

  function step(older: boolean) {
    const previous = last.get(id);
    if (!active && older && previous) return setCursor({ id, generation, text: previous });
    for (let i = index + (older ? -1 : 1); i >= 0 && i < chat.entries.length; i += older ? -1 : 1) {
      const entry = chat.entries[i]!;
      if (
        entry.type === "user" &&
        !entry.continuation &&
        !entry.automated &&
        !entry.taskId &&
        !delegationNotice(entry) &&
        entry.text.trim()
      ) {
        setCursor({ id, generation, text: entry.text, entry });
        return;
      }
    }
    if (!older) {
      setCursor(active?.entry && previous ? { id, generation, text: previous } : undefined);
    } else if (chat.historyStart && !disconnected) {
      setCursor({
        id,
        generation,
        text: active?.text ?? "",
        entry: active?.entry,
        before: chat.historyStart,
      });
    } else if (active?.before) setCursor({ ...active, before: undefined });
  }
  const nextPage = useEffectEvent(() => step(true));
  const before = active?.before;
  useEffect(() => {
    if (!before) return;
    if (chat.historyStart !== before) {
      nextPage();
      return;
    }
    let cancelled = false;
    void loadHistory(id, before).catch((error) => {
      if (cancelled) return;
      setCursor(undefined);
      host.report(error);
    });
    return () => {
      cancelled = true;
    };
  }, [before, chat.historyStart, host, id, loadHistory]);

  return {
    thread: active ? { ...source, draft: active.text } : source,
    key(event: KeyboardEvent<HTMLTextAreaElement>) {
      if (
        !allowed ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        (event.key !== "ArrowUp" && event.key !== "ArrowDown") ||
        event.currentTarget.selectionStart !== event.currentTarget.selectionEnd ||
        (!active && event.key === "ArrowDown")
      )
        return false;
      event.preventDefault();
      if (!before || event.key === "ArrowDown") step(event.key === "ArrowUp");
      return true;
    },
    edit(next: string, inputType: string) {
      if (!next && source.draft.trim() && inputType?.startsWith("delete"))
        last.set(id, source.draft);
      if (active) setCursor(undefined);
    },
    commit() {
      if (!active) return;
      setCursor(undefined);
      if (active.text) setDraft(id, active.text);
    },
  };
}

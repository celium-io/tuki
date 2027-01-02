import { useEffect, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { IconButton } from "../app/IconButton";
import { reportChatWarning, setChatAcknowledged, warningId } from "../host/chatWarnings";
import type { WarningSource } from "../model/state";
import { useHost } from "../host/host";
import { useChats } from "./store";

export function ChatWarning({
  threadId,
  source,
  children,
}: {
  threadId: string;
  source: WarningSource;
  children: ReactNode;
}) {
  const host = useHost();
  const provider = useChats((s) =>
    s.threads[threadId]?.archived ? undefined : s.threads[threadId]?.provider,
  );
  const [id, setId] = useState<string>();
  const warning = useChats((s) => s.chatWarnings?.find((w) => w.id === id));
  // A second visible thread may own the same advisory. If that thread
  // disappears, register the surviving copy with its own thread and position.
  const missing = useChats((s) => !!id && !warning && (s.chatWarnings?.length ?? 0) < 256);
  useEffect(() => {
    const thread = host.chats.getState().threads[threadId];
    if (!thread || thread.archived) return;
    let current = true;
    void warningId(thread, source).then((key) => {
      if (!current) return;
      reportChatWarning(host, thread, source, key);
      setId(key);
    });
    return () => {
      current = false;
    };
  }, [host, threadId, provider, source, missing]);
  const notice = source.kind === "notice";
  if (notice && provider && (!warning || warning.acknowledged)) return null;
  const label = notice
    ? "warning"
    : source.kind === "limit"
      ? "usage limit details"
      : "agent error";
  function toggle() {
    if (!warning) return;
    const current = document.activeElement;
    const chat = current?.closest(".chat");
    const buttons = Array.from(
      chat?.querySelectorAll<HTMLButtonElement>(".chat-warning button") ?? [],
    );
    const index = buttons.findIndex((button) => button === current);
    setChatAcknowledged(host, warning, !warning.acknowledged);
    requestAnimationFrame(() => {
      if (!chat || document.activeElement !== document.body) return;
      const remaining = chat.querySelectorAll<HTMLButtonElement>(".chat-warning button");
      (
        remaining[index] ??
        remaining[index - 1] ??
        chat.querySelector<HTMLElement>(".composer-area textarea")
      )?.focus({ preventScroll: true });
    });
  }
  return (
    <div className={notice ? "notice chat-warning" : "chat-warning"}>
      {warning?.acknowledged ? (
        <button className="text-action" onClick={toggle}>
          Show {label}
        </button>
      ) : (
        <>
          {children}
          {warning && <IconButton title={"Dismiss " + label} icon={X} run={toggle} />}
        </>
      )}
    </div>
  );
}

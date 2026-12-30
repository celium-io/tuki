import { useEffect, useState } from "react";
import type { Reply } from "../platform/replies";
import type { AppCommand, AppRecords, AppChatAction, AppBuilderAction } from "@tuki/protocol";
import { useChats } from "../chat/store";
import { useHost } from "../host/host";

function message(error: unknown) {
  return String(error).replace(/^Error: /, "");
}

type PageAction =
  | {
      type: "builder";
      action: Extract<AppBuilderAction, { type: "open" | "history" | "previewVersion" }>;
    }
  | Extract<AppCommand, { type: "list" | "open" }>
  | (Extract<AppCommand, { type: "records" }> & { change: Extract<AppRecords, { type: "list" }> })
  | (Extract<AppCommand, { type: "chat" }> & { action: Extract<AppChatAction, { type: "read" }> });

// A fresh host snapshot invalidates reads. Writes are never replayed on reconnect.
export function usePage<A extends PageAction>(action: A) {
  type T = Reply<{ type: "apps"; action: A }>;
  const host = useHost();
  const revision = useChats((s) => s.appsRevision);
  const offline = useChats((s) => s.disconnected);
  const [attempt, retry] = useState(0);
  const key = JSON.stringify(action);
  // The definition is immutable at this revision. A record change only needs its page.
  const definition = action.type === "open";
  const invalidate = definition ? undefined : revision;
  const [page, setPage] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    if (offline) return;
    let active = true;
    void host.platform.remote.request({ type: "apps", action: JSON.parse(key) as A }).then(
      (data) => {
        if (active) setPage({ key, data });
      },
      (reason) => {
        if (!active) return;
        // An open editor belongs to this immutable definition. Keep it mounted during recovery.
        setPage((old) => ({
          key,
          ...(definition && old?.key === key ? { data: old.data } : {}),
          error: message(reason),
        }));
      },
    );
    return () => {
      active = false;
    };
  }, [host, definition, invalidate, attempt, key, offline]);
  const current = page?.key === key ? page : undefined;
  const notice = offline ? (
    <p role="status">Reconnecting…</p>
  ) : current?.error ? (
    <p role="alert">
      {current.error}{" "}
      <button type="button" className="soft-btn" onClick={() => retry(attempt + 1)}>
        Retry
      </button>
    </p>
  ) : !current ? (
    <p role="status">Loading…</p>
  ) : null;
  return { data: current?.data, notice };
}

export function useWrite() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const clear = () => setError("");
  async function run(write: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    clear();
    try {
      await write();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, clear };
}

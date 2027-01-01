import { useEffect, useState } from "react";
import type { Reply } from "../platform/replies";
import type {
  AppCommand,
  AppSummary,
  AppRecords,
  AppSourceAction,
  AppChatAction,
  AppBuilderAction,
} from "@tuki/protocol";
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
  | (Extract<AppCommand, { type: "source" }> & {
      action: Extract<AppSourceAction, { type: "read" }>;
    })
  | (Extract<AppCommand, { type: "records" }> & { change: Extract<AppRecords, { type: "list" }> })
  | (Extract<AppCommand, { type: "chat" }> & { action: Extract<AppChatAction, { type: "read" }> });

// A failed read may be pinned to an obsolete revision. Check the catalog by ID
// before offering to switch. A failed lookup still leaves the original Retry.
async function changedApp(
  host: ReturnType<typeof useHost>,
  action: PageAction,
  active: () => boolean,
) {
  const target =
    action.type === "open"
      ? action
      : action.type === "records" || action.type === "chat" || action.type === "source"
        ? action.target
        : action.type === "builder"
          ? action.action.target
          : null;
  if (!target) return;
  let after: string | null = null;
  while (active()) {
    const apps: AppSummary[] = await host.platform.remote.request({
      type: "apps",
      action: { type: "list", after },
    });
    const app = apps.find((item) => item.id === target.app);
    if (app) {
      const changed =
        "published" in target
          ? app.published !== target.published
          : app.revision !== target.revision;
      return changed ? app : undefined;
    }
    if (apps.length < 50) return;
    after = apps[49]!.id;
  }
}

// A fresh host snapshot invalidates reads. Writes are never replayed on reconnect.
export function usePage<A extends PageAction>(action: A, openLatest?: (app: AppSummary) => void) {
  type T = Reply<{ type: "apps"; action: A }>;
  const host = useHost();
  const revision = useChats((s) => s.appsRevision);
  const offline = useChats((s) => s.disconnected);
  const [attempt, retry] = useState(0);
  const key = JSON.stringify(action);
  // The definition is immutable at this revision. A record change only needs its page.
  const definition = action.type === "open";
  const invalidate = definition && !action.draft ? undefined : revision;
  const recover = !!openLatest;
  const [page, setPage] = useState<{
    key: string;
    data?: T;
    error?: string;
    latest?: AppSummary;
    checking?: boolean;
  }>();
  useEffect(() => {
    if (offline) return;
    let active = true;
    void host.platform.remote.request({ type: "apps", action: JSON.parse(key) as A }).then(
      (data) => {
        if (active) setPage({ key, data });
      },
      async (reason) => {
        if (!active) return;
        if (recover)
          setPage((old) => ({
            key,
            data: definition && old?.key === key ? old.data : undefined,
            checking: true,
          }));
        const latest = recover
          ? await changedApp(host, JSON.parse(key) as A, () => active).catch(() => undefined)
          : undefined;
        if (!active) return;
        // An open editor belongs to this immutable definition. Keep it mounted during recovery.
        setPage((old) => ({
          key,
          ...(definition && old?.key === key ? { data: old.data } : {}),
          error: message(reason),
          latest,
        }));
      },
    );
    return () => {
      active = false;
    };
  }, [host, definition, invalidate, attempt, key, offline, recover]);
  const current = page?.key === key ? page : undefined;
  const latest = current?.latest;
  const notice = offline ? (
    <p role="status">Reconnecting…</p>
  ) : current?.checking ? (
    <p role="status">Checking for changes…</p>
  ) : latest && openLatest ? (
    <p role="alert">
      This app changed in another window.{" "}
      <button type="button" className="soft-btn" onClick={() => openLatest(latest)}>
        Open latest
      </button>
    </p>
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

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { chatActions } from "../chat/store";
import { isWaiting, type WorkflowGate } from "../model/attention";
import { alertMode } from "../transport/notifications";
import { linkedAlert } from "../model/linkedHosts";
import { useStore } from "zustand";
import { HostContext, useHost, type Host } from "./host";
import { UnsavedEdits } from "./UnsavedEdits";
import type { HostDirectory, LinkedHost } from "../model/linkedHosts";

type Session = ReturnType<NonNullable<Host["openLink"]>> & {
  revision: string;
  name: string;
  opening?: { thread?: string };
};
type Switcher = {
  home: Host;
  offlineEdits?: ReactNode;
  directory?: HostDirectory;
  hidden: Set<string>;
  hide: (id: string) => void;
  open: (id: string, thread?: string, sideParent?: string) => void;
  initialSide?: string;
  pending?: string;
};

const Switch = createContext<Switcher | undefined>(undefined);
export const useSwitcher = () => useContext(Switch);

function waiting(host: LinkedHost) {
  if (host.status !== "connected") return 0;
  let count = 0;
  for (const thread of host.threads.values())
    if (thread.waiting && !thread.archived && !thread.sideChat) count++;
  return count;
}

// A timeout ends the UI wait, not the server's selection. Keep the viewer
// pending until its actual snapshot arrives or the connection ends.
function waitForSelection(selection: Promise<void>) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Selection timed out")), 10000);
    void selection.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

const hiddenKey = "tuki.hiddenHosts";
function hiddenHosts() {
  try {
    const ids: unknown = JSON.parse(window.localStorage.getItem(hiddenKey) ?? "[]");
    if (Array.isArray(ids))
      return new Set(ids.filter((id): id is string => typeof id === "string"));
  } catch {
    // Storage can be blocked on a paired browser.
  }
  return new Set<string>();
}

async function selectThread(host: Host, thread: string, explicit: boolean) {
  const state = host.chats.getState();
  const target = Object.hasOwn(state.threads, thread) && state.threads[thread];
  if (!target || state.disconnected) throw new Error("Unavailable");
  // A command such as New thread can already have selected a different chat
  // on the server. Only the host picker can reuse a cached, read selection.
  if (!explicit && state.selected === thread && !target.unread) return;
  await chatActions(host).requestSelection(thread);
  if (host.chats.getState().selected !== thread) throw new Error("Selection changed");
}

// Keep the signed-in connection alive. Each additional server gets a viewer
// only when opened. Changing the mounted host clears dialogs and edit targets.
export function HostSwitcher({
  children,
  sidePanels = false,
}: {
  children: ReactNode;
  sidePanels?: boolean;
}) {
  const home = useHost();
  const directory = useStore(home.chats, (state) => state.hosts);
  const disconnected = useStore(home.chats, (state) => state.disconnected);
  const sessions = useRef(new Map<string, Session>());
  const turn = useRef(0);
  const [destination, setActive] = useState<{ host: Host; side?: string }>({ host: home });
  const active = destination.host;
  const [pending, setPending] = useState<string>();
  const [hidden, setHidden] = useState(hiddenHosts);
  const previous = useRef(directory);
  const [notice, setNotice] = useState<ReturnType<typeof linkedAlert>>();
  useEffect(() => {
    const alert = linkedAlert(previous.current, directory, hidden, alertMode());
    previous.current = directory;
    if (alert) setNotice(alert);
  }, [directory, hidden]);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(undefined), 8000);
    return () => clearTimeout(timeout);
  }, [notice]);
  const notified = notice && directory?.linked.get(notice.host);
  useEffect(() => {
    if (!hidden.size && !directory?.linked.size) return;
    try {
      window.localStorage.setItem(hiddenKey, JSON.stringify([...hidden]));
    } catch {
      // Keep the choice for this window even if persistence is unavailable.
    }
  }, [hidden]);
  const [ended, setEnded] = useState<{ id: string; name: string }>();
  const endedVisible = ended && !hidden.has(ended.id);
  useEffect(() => {
    if (!ended) return;
    const timer = setTimeout(() => setEnded(undefined), 6000);
    return () => clearTimeout(timer);
  }, [ended]);
  const [error, setError] = useState("");
  const row = directory?.linked.get(active.id);
  const shown =
    active.id &&
    (!row?.control ||
      row.status === "ended" ||
      row.status === "replaced" ||
      row.control !== sessions.current.get(active.id)?.revision)
      ? home
      : active;

  useEffect(() => {
    if (pending === undefined || pending === shown.id) return;
    // A slow connection must not replace the conversation the viewer just chose.
    const cancel = () => {
      turn.current++;
      setPending(undefined);
    };
    // Cancel on a newer action, never on the delayed result of an older click.
    const stop = chatActions(shown).onNavigate(cancel);
    window.addEventListener("input", cancel, true);
    window.addEventListener("pointerdown", cancel, true);
    return () => {
      stop();
      window.removeEventListener("input", cancel, true);
      window.removeEventListener("pointerdown", cancel, true);
    };
  }, [pending, shown]);

  useEffect(() => {
    // The watch and notification handlers select on the signed-in connection.
    // Reveal that workspace even when its thread ID also exists on another host.
    const reveal = () => {
      turn.current++;
      setPending(undefined);
      setActive({ host: home });
      setError("");
    };
    window.addEventListener("tuki-show-chat", reveal);
    return () => window.removeEventListener("tuki-show-chat", reveal);
  }, [home]);

  useEffect(() => {
    if (disconnected) {
      // Losing the directory already returns the UI to this computer. Restoring
      // its list must never switch the composer back under someone typing.
      turn.current++;
      setPending(undefined);
      setActive({ host: home });
      setNotice(undefined);
      return;
    }
    for (const [id, session] of sessions.current) {
      const row = directory?.linked.get(id);
      if (row?.control === session.revision && row.status !== "ended" && row.status !== "replaced")
        continue;
      sessions.current.delete(id);
      if (row?.status === "ended") setEnded({ id, name: row.name });
      session.close();
      setActive((old) => (old.host === session.host ? { host: home } : old));
    }
  }, [directory, home, disconnected]);

  useEffect(() => {
    const opened = sessions.current;
    return () => {
      turn.current++;
      for (const session of opened.values()) session.close();
      opened.clear();
    };
  }, [home]);

  async function open(id: string, requested?: string, sideParent?: string) {
    const beside = sidePanels && sideParent && id !== shown.id;
    const thread = beside ? sideParent : requested;
    const ticket = ++turn.current;
    setError("");
    setEnded(undefined);
    setNotice(undefined);
    // The active viewer already has a connection. Send its alert click in
    // order with sidebar clicks and New thread, even before a snapshot arrives.
    if (id === shown.id && thread) {
      setPending(undefined);
      void chatActions(shown).selectThread(thread);
      return;
    }
    setPending(id);
    let host = home;
    try {
      if (id) {
        const row = directory?.linked.get(id);
        if (!row?.control || row.status !== "connected" || !home.openLink)
          throw new Error("Host unavailable");
        let session = sessions.current.get(id);
        // The first snapshot must match the requested thread. A different
        // click must not inherit a handshake that can fail with the old target.
        if (
          session &&
          (session.revision !== row.control ||
            (session.opening && session.opening.thread !== thread))
        ) {
          sessions.current.delete(id);
          session.close();
          session = undefined;
        }
        if (!session) {
          const revision = row.control;
          const connection = home.openLink({ id, revision }, thread, () => {
            if (sessions.current.get(id)?.host !== connection.host) return;
            sessions.current.delete(id);
            setActive((old) => (old.host === connection.host ? { host: home } : old));
            setEnded({ id, name: home.chats.getState().hosts?.linked.get(id)?.name ?? row.name });
          });
          session = { ...connection, name: row.name, revision, opening: { thread } };
          sessions.current.set(id, session);
        }
        try {
          await session.ready;
          session.opening = undefined;
        } catch (reason) {
          if (sessions.current.get(id) === session) {
            sessions.current.delete(id);
            session.close();
          }
          throw reason;
        }
        if (turn.current !== ticket || sessions.current.get(id) !== session) return;
        host = session.host;
      }
      // Acknowledgements can precede snapshots. Wait for this viewer’s previous
      // selection to settle before trusting its cached thread or revealing it.
      const actions = chatActions(host);
      while (actions.pendingSelection) {
        // A settled rejection belongs to the earlier click. A timeout while
        // waiting for it still blocks navigation on this viewer.
        await waitForSelection(actions.pendingSelection.catch(() => undefined));
        if (turn.current !== ticket || (id && sessions.current.get(id)?.host !== host)) return;
      }
      const target = thread ?? host.chats.getState().selected;
      if (target) await waitForSelection(selectThread(host, target, thread !== undefined));
      if (turn.current === ticket && (!id || sessions.current.get(id)?.host === host))
        setActive({ host, side: beside ? requested : undefined });
    } catch {
      if (turn.current === ticket)
        setError("Could not open this host or thread. Check access and try again.");
    } finally {
      if (turn.current === ticket) setPending(undefined);
    }
  }

  useEffect(() => {
    function follow(id: string | WorkflowGate) {
      const state = home.chats.getState();
      if (typeof id !== "string") {
        if (state.disconnected || !isWaiting(state.workflows, id)) return;
        turn.current++;
        setPending(undefined);
        setError("");
        home.chats.setState({ openWorkflow: id });
        setActive({ host: home });
        return;
      }
      if (!shown.id) return;
      const target = state.threads[id];
      if (target && !state.disconnected && !target.archived && !target.transient) void open("", id);
    }
    const click = (event: Event) => follow((event as CustomEvent<string>).detail);
    window.addEventListener("tuki:notification", click);
    const off = home.platform.notifications?.onOpen(follow);
    return () => {
      off?.();
      window.removeEventListener("tuki:notification", click);
    };
  }, [shown, home]);

  function hide(id: string) {
    setHidden((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  // An offline viewer still owns its private edits but cannot be selected.
  // Offer only local recovery, scoped to the same control grant.
  const offlineEdits =
    shown === home &&
    Array.from(sessions.current, ([id, session]) => {
      const row = directory?.linked.get(id);
      if (
        row
          ? row.control !== session.revision || row.status === "ended" || row.status === "replaced"
          : !disconnected
      )
        return null;
      return (
        <HostContext key={id} value={session.host}>
          <LinkedEdits name={row?.name ?? session.name} available={row?.status === "connected"} />
        </HostContext>
      );
    });
  return (
    <Switch
      value={{
        home,
        directory,
        hidden,
        hide,
        open,
        pending,
        offlineEdits,
        initialSide: shown === active ? destination.side : undefined,
      }}
    >
      <HostContext key={shown.id} value={shown}>
        {children}
      </HostContext>
      {endedVisible && !error && (
        <div className="host-ended" role="status">
          Access to <bdi>{ended.name}</bdi> ended.
        </div>
      )}
      {!endedVisible &&
        !error &&
        notice &&
        notified?.status === "connected" &&
        !hidden.has(notice.host) &&
        notified.threads.has(notice.thread) && (
          <div className="host-error" role="status">
            <bdi>{notified.name}</bdi>
            {notice.waiting ? "Needs attention" : "Turn finished"}
            {notified.control && (
              <button className="soft-btn" onClick={() => void open(notice.host, notice.thread)}>
                Open thread
              </button>
            )}
            <button className="soft-btn" onClick={() => setNotice(undefined)}>
              Dismiss
            </button>
          </div>
        )}
      {error && (
        <div className="host-error" role="alert">
          {error}
          <button className="soft-btn" onClick={() => setError("")}>
            Dismiss
          </button>
        </div>
      )}
    </Switch>
  );
}

function LinkedEdits({ name, available }: { name: string; available: boolean }) {
  const disconnected = useStore(useHost().chats, (state) => state.disconnected);
  if (available && !disconnected) return null;
  return <UnsavedEdits label={"Unsaved edits · " + name} />;
}

export function ViewerEdits() {
  const state = useSwitcher();
  return (
    <>
      <UnsavedEdits />
      {state?.offlineEdits}
    </>
  );
}

export function HostName() {
  const host = useHost();
  const state = useSwitcher();
  const directory = state?.directory;
  if (!directory?.linked.size) return null;
  const row = directory.linked.get(host.id);
  return (
    <bdi className="approval-host">
      {row ? row.name + " · " + row.origin : directory.name || "This host"}
    </bdi>
  );
}

export function HostPicker() {
  const active = useHost();
  const state = useSwitcher();
  const directory = state?.directory;
  if (!state || !directory?.linked.size) return null;
  const all = [...directory.linked].filter(([id]) => id === active.id || !state.hidden.has(id));
  const count = all.reduce((sum, [id, row]) => sum + (state.hidden.has(id) ? 0 : waiting(row)), 0);
  return (
    <div className="host-picker">
      <select
        aria-label="Active host"
        value={active.id}
        onChange={(e) => state.open(e.target.value)}
      >
        <option value="">{directory.name || "This host"}</option>
        {all.map(([id, row]) => (
          <option key={id} value={id} disabled={!row.control || row.status !== "connected"}>
            {row.name}
            {!row.control
              ? " · View only"
              : row.status !== "connected"
                ? " · Offline"
                : waiting(row)
                  ? " · " + waiting(row) + " waiting"
                  : ""}
          </option>
        ))}
      </select>
      {state.pending && <span role="status">Opening…</span>}
      {!!count && (
        <span role="status" title="Linked threads awaiting input">
          {count} waiting
        </span>
      )}
    </div>
  );
}

import { useEffect, useState, useSyncExternalStore } from "react";
import type { BoardAction, BoardLoss, BoardView } from "@tuki/protocol";
import { useHost, type Host } from "../host/host";
import { changedShapes, findIssue, same, type Issue } from "./shapes";
import { sharedRecord, type Elements, type Problem } from "./sketches";

/** `connection` means this device cannot reach its own server. */
export type Lost = BoardLoss | "connection" | "unknown";
export const lostText: Record<Lost, string> = {
  offline: "The board owner is offline. Tuki keeps trying to reconnect.",
  connection: "This device cannot reach Tuki. It keeps trying to reconnect.",
  ended: "This thread no longer has access to the board. Leave it to request access again.",
  unlinked:
    "This computer is no longer linked to the board owner. Link it again in Settings, then leave this board and request access.",
  update: "Update Tuki on both computers to open this board.",
  unknown: "Tuki cannot open this board right now. It keeps trying.",
};
type Drawing = Omit<BoardView, "elements"> & { elements: Elements };

export interface Shared {
  /** The latest answer, with its permissions and requests. */
  status?: BoardView;
  /** The saved drawing that the canvas started from. It stays while the owner is offline. */
  open?: Drawing;
  /** What the canvas shows. */
  scene: Elements;
  /** A drawing for the open editor to take over. */
  incoming?: Elements;
  /** Counts opened boards, so another board gets a new editor. */
  opened: number;
  dirty: boolean;
  busy: boolean;
  saving: boolean;
  /** Why the unsaved edits would not return the next time this board opens. */
  unstored?: Problem;
  /** Someone else saved while this device had edits. */
  conflict?: Drawing;
  lost?: Lost;
  issue?: Issue;
  problem?: string;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : "Could not reach the board owner.";
const stale = (error: unknown) => message(error).startsWith("Whiteboard changed");
const nothing: Drawing = {
  state: "unavailable",
  revision: "",
  drawing: "",
  access: "off",
  agent: "off",
  requests: [],
  elements: [],
};
const canOpen = (view: BoardView) => view.state === "owner" || view.state === "shared";

/** One thread's shared board. A read never replaces edits that are not saved. */
export function openSharedBoard(host: Host, thread: string) {
  const record = sharedRecord(host, thread, (unstored) => {
    if (state.unstored !== unstored) set({ unstored });
  });
  const listeners = new Set<() => void>();
  let state: Shared = {
    scene: [],
    opened: 0,
    dirty: false,
    busy: false,
    saving: false,
  };
  // The drawing before local edits, as the editor completed it.
  let start: Elements = [];
  // A save whose answer was lost can still have reached the owner.
  let sent: Elements | undefined;
  let edits = 0;
  // An action replaces any answer that is still on its way.
  let ticket = 0;

  function set(next: Partial<Shared>) {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }
  const send = (action: BoardAction) => host.platform.board!(thread, action);

  function show(view: Drawing) {
    start = view.elements;
    sent = undefined;
    const scene = structuredClone([...view.elements]);
    set({
      ...(state.open ? { incoming: scene } : { incoming: undefined, opened: state.opened + 1 }),
      open: view,
      scene,
      dirty: false,
      conflict: undefined,
      issue: undefined,
      problem: undefined,
    });
  }

  // An owner's answer always has a revision.
  const stranded = () => state.open?.revision === "";
  /** Opens the edits from last time while nobody can read the owner's drawing. */
  function strand(): Partial<Shared> {
    const { unsaved } = record;
    if (state.open || !unsaved) return {};
    // Without the drawing they started from, every shape counts as a change.
    start = [];
    return {
      open: { ...nothing, drawing: unsaved.drawing },
      opened: state.opened + 1,
      incoming: undefined,
      scene: unsaved.elements,
      dirty: true,
    };
  }

  function accept(next: BoardView) {
    const { open, conflict, dirty } = state;
    if (!canOpen(next)) {
      const waiting = strand();
      // Another window can leave the board while this one has unsaved shapes.
      const lost =
        next.state === "unavailable"
          ? (next.lost ?? "unknown")
          : dirty || waiting.dirty
            ? "ended"
            : undefined;
      set({ ...waiting, status: next, lost });
      // Unsaved shapes outlive access. A saved drawing only outlives a dropped connection.
      if (open && !dirty && lost !== "offline")
        set({ open: undefined, scene: [], incoming: undefined });
      return;
    }
    const elements = (next.elements as Elements | undefined) ?? (conflict ?? open)?.elements;
    set({ status: next, lost: undefined });
    if (!elements) return;
    const view: Drawing = { ...next, elements };
    if (!open || stranded()) return restore(view);
    // Only its author can settle a conflict, even when the owner's drawing changes back.
    if (!conflict && same(elements, open.elements)) {
      set({ open: view });
      // An earlier version of Tuki renames the drawing with every permission change.
      if (dirty && view.drawing !== open.drawing) keep();
    } else if (!dirty || same(state.scene, start) || same(state.scene, elements)) replace(view);
    else if (sent && same(sent, elements)) {
      // The save arrived. Only later edits are left.
      start = sent;
      sent = undefined;
      set({ open: view, conflict: undefined, problem: undefined });
      keep();
    } else {
      const { access, agent, requests } = view;
      set({ open: { ...open, access, agent, requests }, conflict: view, problem: undefined });
    }
  }

  function replace(view: Drawing) {
    record.keep(undefined);
    show(view);
  }

  /** Opens a board, with the edits that this device could not save last time. */
  function restore(view: Drawing) {
    const { unsaved } = record;
    if (!unsaved || same(unsaved.elements, view.elements)) return replace(view);
    const waiting = strand();
    start = view.elements;
    sent = undefined;
    set({
      ...waiting,
      // Further edits still belong to the version they started from.
      open: { ...view, drawing: unsaved.drawing },
      conflict: unsaved.drawing === view.drawing ? undefined : view,
      problem: undefined,
    });
  }

  function keep() {
    record.keep({ drawing: state.open?.drawing ?? "", elements: state.scene });
  }

  async function refresh() {
    if (state.busy || state.saving) return;
    const own = ++ticket;
    const known = (state.conflict ?? state.open ?? state.status)?.revision;
    try {
      const next = await send({ type: "read", ...(known && { known }) });
      if (own === ticket) accept(next);
    } catch {
      const { disconnected } = host.chats.getState();
      if (own === ticket) set({ ...strand(), lost: disconnected ? "connection" : "unknown" });
    }
  }

  /** Runs one permission action. False means that nothing changed. */
  async function run(action: BoardAction) {
    if (state.busy || state.saving) return false;
    ticket++;
    set({ busy: true, problem: undefined });
    try {
      accept(await send(action));
      return true;
    } catch (error) {
      set({ problem: message(error) });
      if (stale(error)) {
        const next = await send({ type: "read" }).catch(() => undefined);
        if (next) accept(next);
        set({ problem: "Access changed while you reviewed it. Check it and choose again." });
      }
      return false;
    } finally {
      set({ busy: false });
    }
  }

  /** Reads the owner's drawing before deciding what a failed save means. */
  async function settle(mine: Elements, open: Drawing, error: unknown) {
    const latest = await send({ type: "read" });
    const elements = latest.elements as Elements | undefined;
    if (!canOpen(latest) || !elements) {
      sent = mine;
      accept(latest);
      return;
    }
    if (same(elements, mine)) return latest;
    const untouched = same(elements, open.elements) || (sent && same(elements, sent));
    // The owner refused this drawing or this thread. Sending it again changes nothing.
    if (untouched && (latest.access !== "edit" || latest.revision === open.revision)) {
      accept(latest);
      throw error;
    }
    if (untouched) return send({ type: "save", revision: latest.revision, elements: [...mine] });
    accept(latest);
  }

  async function save() {
    const { open, conflict, saving, busy } = state;
    if (!open || stranded() || conflict || saving || busy) return;
    const issue = findIssue(state.scene);
    if (issue) return set({ issue, problem: undefined });
    // The editor changes shapes in place, and drawing can go on during the save.
    const mine = structuredClone([...state.scene]);
    const saved = edits;
    ticket++;
    set({ saving: true, issue: undefined, problem: undefined });
    try {
      const reply = await send({
        type: "save",
        revision: open.revision,
        elements: [...mine],
      }).catch((error) => settle(mine, open, error));
      if (!reply) return;
      start = mine;
      sent = undefined;
      const dirty = edits !== saved;
      set({
        status: reply,
        open: { ...reply, elements: mine },
        conflict: undefined,
        lost: undefined,
        dirty,
      });
      if (dirty) keep();
      else record.keep(undefined);
    } catch (error) {
      sent = mine;
      set({ problem: message(error) });
    } finally {
      set({ saving: false });
    }
  }

  return {
    get state() {
      return state;
    },
    record,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    refresh,
    run,
    save,
    /** The editor fills in missing fields. Comparing against those would show false changes. */
    loaded(elements: Elements) {
      if (!state.dirty) start = structuredClone([...elements]);
    },
    edit(scene: Elements) {
      edits++;
      const { dirty, issue, problem } = state;
      // Drawing reports every movement. Only render when something visible changes.
      if (dirty && !issue && !problem && !scene.length === !state.scene.length)
        state = { ...state, scene };
      else set({ scene, dirty: true, issue: undefined, problem: undefined });
      keep();
    },
    /** Drops the unsaved edits and shows the latest saved drawing. */
    discard() {
      const { conflict, open, status, saving, lost } = state;
      // The owner can already have the drawing that is being saved.
      if (!open || saving) return;
      edits++;
      if (stranded()) {
        record.keep(undefined);
        set({ open: undefined, scene: [], dirty: false });
      } else replace(conflict ?? open);
      if (!status) return;
      accept({ ...status, elements: undefined });
      // The last answer can be older than a lost connection.
      if (canOpen(status)) set({ lost });
    },
    clearProblem: () => set({ problem: undefined }),
    changes: () => changedShapes(start, state.scene),
  };
}
export type SharedBoard = ReturnType<typeof openSharedBoard>;

export function useSharedBoard(thread: string) {
  const host = useHost();
  const [board] = useState(() => openSharedBoard(host, thread));
  const state = useSyncExternalStore(board.subscribe, () => board.state);
  useEffect(() => {
    const { flush, changed } = board.record;
    window.addEventListener("pagehide", flush);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [board]);
  return { ...state, server: board };
}

/** Reads the board now and every few seconds while it is active. */
export function useBoardUpdates(board: SharedBoard, active: boolean) {
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    async function poll() {
      if (!document.hidden) await board.refresh();
      if (!stopped) timer = setTimeout(poll, 3000);
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, board]);
}

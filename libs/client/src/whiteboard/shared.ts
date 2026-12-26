import { useEffect, useRef, useState } from "react";
import type { BoardAction, BoardView } from "@tuki/protocol";
import { useHost } from "../host/host";
import type { Elements } from "./sketches";

/** Only a user action opens a server board. A read must never replace a pending local edit. */
export function useSharedBoard(thread: string, accessOpen = false) {
  const host = useHost();
  const [view, setView] = useState<BoardView>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [scene, setScene] = useState<Elements>([]);
  const pending = useRef(false);
  const request = useRef(0);
  const shared = view?.state === "owner" || view?.state === "shared";

  function edit(next: Elements) {
    setScene(next);
    pending.current = true;
    setDirty(true);
  }
  function reset() {
    request.current++;
    setView(undefined);
    setProblem("");
    setBusy(false);
    setDirty(false);
    pending.current = false;
    setScene([]);
  }
  async function run(action: BoardAction, background = false) {
    if (!host.platform.board) return;
    const ticket = ++request.current;
    if (!background) setBusy(true);
    try {
      const next = await host.platform.board(thread, action);
      if (ticket !== request.current) return;
      if (background && pending.current) {
        if (next.revision !== view?.revision)
          setProblem("The board changed. Save a PNG or discard your edits and reload.");
        return;
      }
      setProblem("");
      if (next.revision === view?.revision && background) return;
      if (action.type === "save" || !background) {
        pending.current = false;
        setDirty(false);
      }
      if (
        next.elements ||
        next.state === "private" ||
        next.state === "pending" ||
        next.state === "unavailable"
      ) {
        setGeneration((n) => n + 1);
        setScene(structuredClone(next.elements ?? []) as Elements);
      }
      setView(next);
    } catch (e) {
      if (ticket === request.current)
        setProblem(e instanceof Error ? e.message : "Could not reach the board owner.");
    } finally {
      if (ticket === request.current && !background) setBusy(false);
    }
  }
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  useEffect(() => {
    // Reconnection must not switch away from a private sketch during a stroke.
    if (!view || view.state === "private" || (!shared && !accessOpen) || busy || dirty || problem)
      return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!document.hidden && !pending.current)
        await run({ type: "read", known: view.revision }, true);
      if (!stopped) timer = setTimeout(poll, 3000);
    };
    timer = setTimeout(poll, 3000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [view, busy, dirty, problem, shared, accessOpen]);
  return { generation, view, shared, scene, edit, reset, problem, dirty, busy, run };
}

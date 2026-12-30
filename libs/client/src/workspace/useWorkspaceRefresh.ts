import { useEffect, useState } from "react";
import { useHost } from "../host/host";

export function useWorkspaceRefresh(root: string, git = true) {
  const host = useHost();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function schedule() {
      if (timer === undefined)
        timer = setTimeout(() => {
          timer = undefined;
          setRevision((n) => n + 1);
        }, 150);
    }
    const stop = host.chats.subscribe((state, prev) => {
      if (git && state.gitRevisions?.[root] !== prev.gitRevisions?.[root]) schedule();
      if (state.threads === prev.threads && state.chats === prev.chats) return;
      for (const [id, t] of Object.entries(state.threads)) {
        if (t.workspace !== root) continue;
        const before = prev.threads[id];
        if (
          (before?.busy && !t.busy) ||
          t.completedTurn !== before?.completedTurn ||
          state.chats[id]?.toolRevision !== prev.chats[id]?.toolRevision
        ) {
          schedule();
          break;
        }
      }
    });
    function reload(event: Event) {
      if (event instanceof CustomEvent && event.detail === root) setRevision((n) => n + 1);
    }
    window.addEventListener("tuki:workspace-refresh", reload);
    window.addEventListener("focus", schedule);
    window.addEventListener("tuki:git-changed", schedule);
    return () => {
      stop();
      clearTimeout(timer);
      window.removeEventListener("tuki:workspace-refresh", reload);
      window.removeEventListener("focus", schedule);
      window.removeEventListener("tuki:git-changed", schedule);
    };
  }, [root, host, git]);
  return [
    revision,
    () => window.dispatchEvent(new CustomEvent("tuki:workspace-refresh", { detail: root })),
  ] as const;
}

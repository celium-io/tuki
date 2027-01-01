import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import { useHost } from "../host/host";
import { canRevisit, visits } from "../host/visits";
import { useChats, useChatActions } from "../chat/store";
import { controlKey } from "../platform/keys";
import { useProjectLabel } from "../preferences/store";

function useThreadVisibility(mainId: string | null, sideId: string | null, otherSide?: string) {
  const host = useHost();
  const canReport = useChats((s) => s.supportsVisibility && !s.disconnected);
  useEffect(() => {
    if (!canReport) return;
    function reportVisibility() {
      const visible = document.visibilityState === "visible";
      void host.platform.remote
        .request({
          type: "visibleThreads",
          focused: document.hasFocus(),
          main: visible ? mainId : null,
          side: visible ? sideId : null,
          ...(visible && otherSide ? { otherSide } : {}),
        })
        .catch(host.report);
    }
    reportVisibility();
    document.addEventListener("visibilitychange", reportVisibility);
    window.addEventListener("focus", reportVisibility);
    window.addEventListener("blur", reportVisibility);
    return () => {
      document.removeEventListener("visibilitychange", reportVisibility);
      window.removeEventListener("focus", reportVisibility);
      window.removeEventListener("blur", reportVisibility);
    };
  }, [host, canReport, mainId, sideId, otherSide]);
  // Switching hosts leaves the old connection alive for sidebar updates.
  useEffect(
    () => () => {
      const state = host.chats.getState();
      if (state.supportsVisibility && !state.disconnected)
        void host.platform.remote
          .request({ type: "visibleThreads", main: null, side: null })
          .catch(host.report);
    },
    [host],
  );
}

export function useThreadVisits(
  visible: boolean,
  onOpen: (id: string) => void,
  sideId: string | null = null,
  otherSide?: string,
) {
  const host = useHost();
  const { visit, choices, navigating } = visits(host);
  const { selectThread, onNavigate } = useChatActions();
  const selected = useChats((s) => s.selected);
  const ready = useChats((s) => !!s.chats[s.selected] && !s.disconnected);
  useThreadVisibility(visible && ready ? selected : null, sideId, otherSide);
  const transient = useChats((s) => s.threads[s.selected]?.transient);
  const label = useProjectLabel(host.platform.phone ? "compact" : "name");
  useLayoutEffect(() => onNavigate(navigating), [onNavigate, navigating]);
  useLayoutEffect(() => {
    if (visible && ready) visit(host.chats.getState());
  }, [host, visit, visible, ready, selected, transient]);
  const previous = useChats((s) => choices(s)[0]);
  const [preview, setPreview] = useState<{ from: string; id: string }>();
  const target = preview?.id;
  const candidate = useChats((s) =>
    target && canRevisit(s, target) ? s.threads[target] : undefined,
  );
  const active = visible && ready && !!candidate && preview?.from === selected;
  if (preview && !active) setPreview(undefined);

  function open(id: string) {
    const state = host.chats.getState();
    if (
      state.disconnected ||
      state.selected !== selected ||
      id === selected ||
      !canRevisit(state, id)
    )
      return;
    onOpen(id);
    void selectThread(id);
  }
  const down = useEffectEvent((e: KeyboardEvent) => {
    if (
      !visible ||
      !ready ||
      !previous ||
      e.defaultPrevented ||
      e.isComposing ||
      e.key !== "Tab" ||
      !e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      (e.target instanceof Element &&
        e.target.closest(".tuki-browser,.ws-terminal,[role=dialog],[role=menu]")) ||
      document.querySelector('[aria-modal="true"],[role=dialog]:not([aria-modal="false"])')
    )
      return;
    e.preventDefault();
    const ids = choices(host.chats.getState());
    const index = target ? ids.indexOf(target) : -1;
    const next = e.shiftKey ? (index <= 0 ? ids.length - 1 : index - 1) : (index + 1) % ids.length;
    if (ids[next]) setPreview({ from: selected, id: ids[next] });
  });
  const release = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== "Control" || !active || !target) return;
    setPreview(undefined);
    open(target);
  });
  const escape = useEffectEvent((e: KeyboardEvent) => {
    if (!active || ["Tab", "Shift", "Control"].includes(e.key)) return;
    setPreview(undefined);
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
  });
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const cancel = () => setPreview(undefined);
    window.addEventListener("keydown", (e) => down(e), { signal });
    window.addEventListener("keydown", (e) => escape(e), { signal, capture: true });
    window.addEventListener("keyup", (e) => release(e), { signal, capture: true });
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener("pointerdown", cancel, { signal, capture: true });
    document.addEventListener("visibilitychange", cancel, { signal });
    return () => controller.abort();
  }, []);
  return {
    previous: ready && previous ? () => open(previous) : undefined,
    preview: (
      <div
        role="status"
        aria-label="Recent threads"
        aria-atomic="true"
        className={active ? "dialog thread-preview" : "thread-preview-empty"}
      >
        {active && (
          <>
            <small>
              Recent threads · <bdi>{label(candidate.workspace)}</bdi>
            </small>
            <strong dir="auto">{candidate.title}</strong>
            <small>Release {controlKey} to open · Esc to cancel</small>
          </>
        )}
      </div>
    ),
  };
}

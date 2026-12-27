import type { Workflow } from "@tuki/protocol";
import { isWaiting, waitingWorkflows } from "../model/attention";
import type { Thread } from "../model/model";
import type { Platform } from "../platform/platform";

export const alertKey = "tuki.notifications";
export function alertMode() {
  try {
    return window.localStorage?.getItem(alertKey) ?? "off";
  } catch {
    return "off";
  }
}

export function threadAlert(
  previous: Thread | undefined,
  next: Thread,
  mode: string,
  visible: boolean,
) {
  if (
    visible ||
    next.transient ||
    next.archived ||
    next.sideChat ||
    (mode !== "all" && mode !== "attention")
  )
    return;
  if (next.waiting) return previous?.waiting ? undefined : "attention";
  if (
    mode === "all" &&
    next.completedTurn &&
    next.completedTurn !== previous?.completedTurn &&
    next.organization?.type !== "snoozed"
  )
    return "completed";
}

export function notifyWorkflows(
  native: Platform["notifications"],
  previous: Workflow[],
  next: Workflow[],
) {
  if (!native || !["attention", "all"].includes(alertMode())) return;
  for (const { gate } of waitingWorkflows(next)) {
    if (isWaiting(previous, gate)) continue;
    void native.show(gate, "workflow").catch(() => {
      /* The window may already be closed. */
    });
  }
}

export function notifyThread(
  native: Platform["notifications"],
  previous: Thread | undefined,
  next: Thread,
  selected: string,
) {
  const mode = alertMode();
  if (mode === "off") return;
  const kind = threadAlert(
    previous,
    next,
    mode,
    next.id === selected &&
      document.hasFocus() &&
      !document.hidden &&
      !!document.querySelector('.center[data-host=""] .composer')?.checkVisibility(),
  );
  if (!kind) return;
  if (native) {
    void native.show(next.id, kind).catch(() => {
      /* The window may already be closed. */
    });
    return;
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const alert = new Notification("Tuki", {
      body: kind === "attention" ? "A thread needs your attention." : "A turn finished.",
      tag: "tuki-" + next.id,
    });
    alert.onclick = () => {
      alert.close();
      window.focus();
      window.dispatchEvent(new CustomEvent("tuki:notification", { detail: next.id }));
    };
  } catch {
    /* Some browsers only support service worker notifications. */
  }
}

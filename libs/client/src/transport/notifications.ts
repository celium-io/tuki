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

export const previewKey = "tuki.notificationPreview";
export function previewMode() {
  try {
    const mode = window.localStorage?.getItem(previewKey);
    return mode === "project" || mode === "thread" ? mode : "private";
  } catch {
    return "private";
  }
}

function notificationContext(workspace: string, title: string, label?: (path: string) => string) {
  const mode = previewMode();
  if (mode === "private") return undefined;
  const project = label?.(workspace) ?? workspace.split(/[\\/]/).filter(Boolean).at(-1);
  return (
    [project, mode === "thread" && title]
      .filter(Boolean)
      .join(" · ")
      .replace(/[\r\n\t]+/g, " ")
      .slice(0, 160) || undefined
  );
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
  label?: (path: string) => string,
) {
  if (!native || !["attention", "all"].includes(alertMode())) return;
  for (const { gate, workspace, title } of waitingWorkflows(next)) {
    if (isWaiting(previous, gate)) continue;
    void native.show(gate, "workflow", notificationContext(workspace, title, label)).catch(() => {
      /* The window may already be closed. */
    });
  }
}

export function notifyThread(
  native: Platform["notifications"],
  previous: Thread | undefined,
  next: Thread,
  selected: string,
  label?: (path: string) => string,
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
  const context = notificationContext(next.workspace, next.title, label);
  if (native) {
    void native.show(next.id, kind, context).catch(() => {
      /* The window may already be closed. */
    });
    return;
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const alert = new Notification(context ?? "Tuki", {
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

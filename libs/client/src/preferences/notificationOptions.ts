import type { AlertKind, NotificationOptions } from "@tuki/protocol";

export const optionsKey = "tuki.notificationOptions";
export const accessibilityKey = "tuki.announcements";
export const titleKey = "tuki.windowTitle";
export const badgeKey = "tuki.waitingBadge";
export const preferenceChange = "tuki:notificationSettings";

export function readOption(key: string) {
  try {
    return window.localStorage?.getItem(key);
  } catch {
    return null;
  }
}

export function defaultOptions(
  mode: string,
  preview: NotificationOptions["preview"],
): NotificationOptions {
  return {
    approvals: true,
    questions: true,
    finished: mode === "all",
    failures: mode !== "attention" && mode !== "all",
    sideChats: false,
    sound: true,
    preview,
  };
}

export function localOptions(mode: string, preview: NotificationOptions["preview"]) {
  const options = defaultOptions(mode, preview);
  try {
    const stored = JSON.parse(readOption(optionsKey) || "{}");
    for (const key of [
      "approvals",
      "questions",
      "finished",
      "failures",
      "sideChats",
      "sound",
    ] as const) {
      if (typeof stored?.[key] === "boolean") options[key] = stored[key];
    }
  } catch {
    // Malformed local overrides cannot change the lock screen preview.
  }
  return options;
}

export function accepts(options: NotificationOptions, kind: AlertKind, sideChat?: boolean) {
  if (sideChat && !options.sideChats) return false;
  switch (kind) {
    case "approval":
      return options.approvals;
    case "question":
      return options.questions;
    case "completed":
      return options.finished;
    case "failure":
      return options.failures;
  }
}

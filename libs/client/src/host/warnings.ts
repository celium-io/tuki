import type { BackupWarning } from "../platform/platform";
import type { HostWarning } from "../platform/view";
import { hostKey, type Host } from "./host";

export type WorkspaceWarning = (HostWarning | BackupWarning) & { acknowledged?: boolean };

function key(host: Host, kind: WorkspaceWarning["kind"]) {
  return hostKey(host, "tuki.warning." + kind);
}

function reason(warning: WorkspaceWarning) {
  return warning.kind === "web" ? (warning.retrying ? "retrying" : "offline") : warning.reason;
}

// A desktop profile has its own storage. Keep only the active reason, never a message or path.
function forget(host: Host, kind: WorkspaceWarning["kind"]) {
  try {
    window.localStorage.removeItem(key(host, kind));
  } catch {
    // The current viewer can still acknowledge reports in memory.
  }
}

function received<T extends HostWarning | BackupWarning>(
  host: Host,
  previous: WorkspaceWarning | undefined,
  next: T,
) {
  if (previous?.kind === next.kind && reason(previous) === reason(next))
    return { ...next, acknowledged: previous.acknowledged };
  let acknowledged = false;
  try {
    acknowledged = window.localStorage.getItem(key(host, next.kind)) === reason(next);
  } catch {
    // Storage can be disabled.
  }
  if (!acknowledged) forget(host, next.kind);
  return { ...next, acknowledged };
}

export function reportHostWarning(host: Host, warning?: HostWarning) {
  // An outage masks phone setup until the web host returns. It cannot confirm recovery.
  if (!warning) forget(host, "phone");
  if (warning?.kind !== "web") forget(host, "web");
  const previous = host.chats.getState().hostWarning;
  host.chats.setState({ hostWarning: warning && received(host, previous, warning) });
}

export function reportBackupWarning(host: Host, warning?: BackupWarning) {
  if (!warning) forget(host, "backup");
  const previous = host.chats.getState().backupWarning;
  host.chats.setState({ backupWarning: warning && received(host, previous, warning) });
}

export function acknowledge(host: Host, warning: WorkspaceWarning) {
  const field = warning.kind === "backup" ? "backupWarning" : "hostWarning";
  if (host.chats.getState()[field] !== warning) return;
  try {
    window.localStorage.setItem(key(host, warning.kind), reason(warning));
  } catch {
    // Retain the acknowledgement for this viewer even when persistence is unavailable.
  }
  host.chats.setState({ [field]: { ...warning, acknowledged: true } });
}

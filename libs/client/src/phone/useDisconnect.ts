import { useState } from "react";

export const disconnectWarning =
  "Disconnecting permanently deletes private sketches and unsent work saved only on this device. Synced drafts and messages stay on your computer.";

export function useDisconnect(forget: () => Promise<void>) {
  const [state, setState] = useState<"ready" | "pending" | "failed">("ready");
  const pending = state === "pending";
  const failed = state === "failed";
  return {
    pending,
    label: pending ? "Disconnecting…" : failed ? "Try again" : "Disconnect",
    error: failed
      ? "Tuki couldn’t confirm the disconnect. Check Phone access on your computer. If this device is still listed, try again or revoke it there."
      : undefined,
    reset: () => !pending && setState("ready"),
    confirm() {
      setState("pending");
      void forget().catch(() => setState("failed"));
    },
  };
}

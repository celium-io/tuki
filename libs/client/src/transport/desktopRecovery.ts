import type { Host } from "../host/host";
import type { Native } from "../platform/view";
import type { Platform } from "../platform/platform";
import type { pendingDrafts } from "./drafts";

type DesktopSession = {
  host: Host;
  edits: ReturnType<typeof pendingDrafts>;
  connection: { readonly ready: boolean; readonly pending: number };
  sending: ReadonlySet<string>;
  hasTerminals(): boolean;
};

export function desktopRecovery(
  { updates, backups }: Pick<Native, "updates" | "backups">,
  { host, edits: { drafts, syncDrafts }, connection, sending, hasTerminals }: DesktopSession,
): Pick<Platform, "updates" | "backups"> {
  return {
    updates: updates
      ? {
          watch: updates.watch,
          async run(action, version) {
            if (action === "restart") {
              await syncDrafts();
              const state = host.chats.getState();
              if (!connection.ready || drafts.size || sending.size || connection.pending)
                throw Error("Wait for pending changes to finish syncing.");
              if (
                hasTerminals() ||
                state.jobs?.length ||
                Object.values(state.threads).some((t) => t.busy || t.waiting || t.backgroundWork) ||
                state.workflows.some((w) =>
                  w.runs.some((r) => r.status === "running" || r.status === "waiting"),
                )
              )
                throw Error(
                  "Finish running conversations, workflows, project jobs and terminals first.",
                );
            }
            await updates.run(action, version);
          },
        }
      : undefined,
    backups: backups && {
      ...backups,
      async daily(enabled) {
        // Opening Settings can create today's copy, even without changing the switch.
        if (enabled !== false && drafts.size) await syncDrafts();
        return backups.daily(enabled);
      },
      async export() {
        await syncDrafts();
        if (!connection.ready || drafts.size)
          throw new Error("Wait for your drafts to sync before exporting.");
        return backups.export();
      },
    },
  };
}

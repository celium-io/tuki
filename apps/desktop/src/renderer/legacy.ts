import Dexie from "dexie";
import type { Platform } from "@tuki/client/shared/platform";
import type { Thread } from "@tuki/client/core/model";
import { legacyPreferences } from "@tuki/client/shared/preferences";

// Read-only bridge for pre-server desktop profiles. A retry skips committed threads.
export async function importDesktop(request: Platform["remote"]["request"], workspace?: string) {
  const source = "desktop-" + location.protocol;
  if (await request<boolean>({ type: "imported", source })) return;
  const prefs = localStorage.getItem("tuki.preferences");
  const history = await Dexie.exists("tuki");
  if (!history && !prefs) return;
  if (prefs) {
    const legacy = legacyPreferences.parse(JSON.parse(prefs).state);
    await request({ type: "importPreferences", value: legacy });
  }
  if (history) {
    const db = new Dexie("tuki");
    await db.open();
    try {
      const threads = await db.table<Thread>("threads").toArray();
      const hasOutbox = db.tables.some((t) => t.name === "outbox");
      for (const thread of threads) {
        const rows = (table: string) =>
          db.table(table).where("threadId").equals(thread.id).toArray();
        await request({
          type: "importThread",
          data: {
            thread,
            entries: await rows("entries"),
            usage: await rows("usage"),
            outbox: hasOutbox ? await db.table("outbox").get(thread.id) : undefined,
          },
        });
      }
      const last = localStorage.getItem("lastThread");
      // Import all history, but never redirect a newly chosen project to an old folder.
      if (last && threads.some((t) => t.id === last && !t.archived && t.workspace === workspace))
        await request({ type: "thread", threadId: last, action: { type: "selectThread" } });
    } finally {
      db.close();
    }
  }
  await request({ type: "markImported", source });
}

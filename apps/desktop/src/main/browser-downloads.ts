import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { open, writeFile } from "node:fs/promises";
import type { BrowserDownload } from "@tuki/protocol";
import { webUrl } from "@tuki/client/shared/browser";

type Row = {
  info: BrowserDownload;
  item?: Electron.DownloadItem;
  destination?: string;
};

function filename(value: string) {
  const safe = basename(value)
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, "_")
    .replace(/[. ]+$/, "");
  if (
    !safe ||
    safe.startsWith(".") ||
    safe.length > 180 ||
    /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(safe)
  )
    return "download";
  return safe;
}

// Chromium owns the save dialog, partial file, cancellation and platform
// quarantine. Ensure the internet zone is present even for loopback downloads.
async function markInternet(path: string) {
  if (process.platform !== "win32") return;
  try {
    await writeFile(path + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n", { flag: "wx" });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    const marker = await open(path + ":Zone.Identifier", "r");
    try {
      const buffer = Buffer.alloc(4096);
      const { bytesRead } = await marker.read(buffer);
      const zone = buffer
        .toString("utf8", 0, bytesRead)
        .match(/^\[ZoneTransfer\]\r?\nZoneId=(\d+)\r?$/im)?.[1];
      if (zone !== "3" && zone !== "4") throw new Error("Missing internet zone");
    } finally {
      await marker.close();
    }
  }
}

export function browserDownloads(
  notify: (rows: BrowserDownload[]) => void,
  reveal: (path: string) => void,
  mark = markInternet,
) {
  const rows = new Map<string, Row>();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const list = () => Array.from(rows.values(), ({ info }) => ({ ...info })).reverse();
  function publish() {
    clearTimeout(timer);
    timer = undefined;
    if (!closed) notify(list());
  }
  function accept(item: Electron.DownloadItem) {
    if (
      closed ||
      !item.getURLChain().length ||
      item.getURLChain().some((url) => !webUrl(url)) ||
      Array.from(rows.values()).filter((row) => row.item).length >= 4
    )
      return false;
    const id = randomUUID();
    const name = filename(item.getFilename());
    // Never set a save path supplied by the page, agent or renderer.
    item.setSaveDialogOptions({ title: "Save download", defaultPath: name });
    const row: Row = {
      info: { id, name, status: "saving", received: 0, total: Math.max(0, item.getTotalBytes()) },
      item,
    };
    while (rows.size >= 24) {
      const oldest = Array.from(rows).find(
        ([, value]) => !value.item && value.info.status !== "saving",
      );
      if (!oldest) return false;
      rows.delete(oldest[0]);
    }
    rows.set(id, row);
    function progress() {
      row.info.received = Math.max(0, item.getReceivedBytes());
      row.info.total = Math.max(0, item.getTotalBytes());
    }
    item.on("updated", (_event, state) => {
      if (!row.item || closed) return;
      if (state === "interrupted") {
        item.cancel();
        return;
      }
      progress();
      timer ??= setTimeout(publish, 150);
    });
    item.once("done", (_event, state) => {
      if (closed) return;
      progress();
      row.item = undefined;
      if (state !== "completed" || !item.getSavePath()) {
        row.info.status = state === "cancelled" ? "cancelled" : "failed";
        publish();
        return;
      }
      const path = item.getSavePath();
      void mark(path)
        .then(
          () => {
            row.destination = path;
            row.info.name = filename(path);
            row.info.status = "saved";
          },
          () => {
            row.info.status = "unmarked";
          },
        )
        .finally(publish);
    });
    publish();
    return true;
  }
  return {
    accept,
    list,
    action(id: string, action: "cancel" | "reveal") {
      const row = rows.get(id);
      if (action === "cancel" && row?.item) return row.item.cancel();
      if (action === "reveal" && row?.destination) return reveal(row.destination);
      throw new Error("This download is no longer available.");
    },
    dispose() {
      closed = true;
      clearTimeout(timer);
      for (const row of rows.values()) row.item?.cancel();
      rows.clear();
    },
  };
}

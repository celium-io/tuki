import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { app, dialog, type BrowserWindow } from "electron";
import { z } from "zod";
import type { BackupWarning, DailyBackup } from "@tuki/client/shared/platform";
import { runtime } from "./server";
import { mainFrameHandler } from "./main-frame.ts";

const filters = [{ name: "Tuki backup", extensions: ["tuki"] }];
const summary = z.object({
  digest: z.string(),
  created: z.int(),
  projects: z.array(z.string()),
  threads: z.int(),
  entries: z.int(),
  queued: z.int(),
  schedules: z.int(),
});

// A restored desktop starts without the source profile's signing and phone settings.
function backupEnvironment(profile: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, TUKI_DATA_DIR: profile };
  for (const name of Object.keys(env)) {
    if (
      [
        "TUKI_WORKFLOW_KEYS_FILE",
        "TUKI_PUSH_RELAY_FILE",
        "TUKI_REMOTE_ORIGIN",
        "TUKI_REMOTE_PORT",
      ].includes(name.toUpperCase())
    )
      delete env[name];
    if (app.isPackaged && name.toUpperCase() === "TUKI_WORKSPACE") delete env[name];
  }
  return env;
}

async function run(
  dataDir: string,
  operation: "export" | "identify" | "replace" | "review" | "restore",
  ...args: string[]
): Promise<unknown> {
  try {
    const { stdout } = await promisify(execFile)(runtime.server, ["--backup", operation, ...args], {
      windowsHide: true,
      env: backupEnvironment(dataDir),
      maxBuffer: 4 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch (error) {
    // Only the server's structured, public explanation may reach a viewer.
    // stderr and the Node exception can include paths and untrusted file contents.
    const { stdout } = z.object({ stdout: z.string() }).safeParse(error).data ?? {};
    let message: string | undefined;
    if (stdout) {
      try {
        message = z.object({ error: z.string().max(300) }).parse(JSON.parse(stdout)).error;
      } catch {
        // The helper can exit before producing a complete reply.
      }
    }
    throw new Error(message ?? "Tuki could not finish the backup operation. Try again.");
  }
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

// A hint for Settings only. Metadata cannot prove integrity or authorize a restore.
async function dailyStamp(path: string) {
  const file = await lstat(path, { bigint: true }).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!file) return;
  if (!file.isFile()) throw new Error("Choose a regular Tuki backup file.");
  return [path, file.dev, file.ino, file.size, file.birthtimeNs, file.mtimeNs, file.ctimeNs].join(
    ":",
  );
}

export function startBackups(dataDir: string) {
  const directory = join(dataDir, "backups");
  const preference = join(dataDir, "daily-backup");
  let pending: Promise<DailyBackup> | undefined;
  let reviewed: string | undefined;
  let warning: BackupWarning | undefined;
  let checked = false;
  const viewers = new Set<Electron.WebContents>();
  function publish(next?: BackupWarning) {
    checked = true;
    warning = next;
    for (const viewer of viewers) viewer.send("backup:warning", next);
  }
  async function check(change?: boolean | "scheduled"): Promise<DailyBackup> {
    const previous = change === undefined ? reviewed : undefined;
    reviewed = undefined;
    if (typeof change === "boolean")
      await writeFile(preference, change ? "on" : "off", { mode: 0o600 });
    const enabled = await readFile(preference, "utf8").then(
      (value) => value === "on",
      (error) => {
        if (error.code === "ENOENT") return false;
        throw new Error("Could not read the daily backup preference.");
      },
    );
    const path = join(directory, today() + ".tuki");
    if (!enabled) {
      publish();
      return { enabled, directory };
    }
    let operation: BackupWarning["reason"] = "folder";
    try {
      const stamp = await dailyStamp(path);
      if (!stamp) {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        // Export verifies a temporary file. Only a review of the published path
        // can establish a stable stamp for subsequent Settings reads.
        operation = "export";
        await run(dataDir, "export", path);
      } else {
        if (stamp !== previous) {
          operation = "review";
          await run(dataDir, "review", path);
          if ((await dailyStamp(path)) !== stamp)
            throw new Error("The daily backup changed during review. Try again.");
        }
        reviewed = stamp;
      }
      publish();
      return { enabled, directory, saved: path };
    } catch (error) {
      const reason =
        error instanceof Error && !("code" in error)
          ? error.message
          : "Tuki cannot open the backups folder. Check its permissions.";
      const message = "Daily backup failed. " + reason;
      publish({ kind: "backup", reason: operation, message });
      return { enabled, directory, error: message };
    }
  }
  function daily(change?: boolean | "scheduled"): Promise<DailyBackup> {
    if (pending && change === undefined) return pending;
    // A timer or preference change must run even if a status read is in flight.
    const begin = () => check(change);
    const work = pending ? pending.then(begin, begin) : begin();
    const result = work
      .catch(() => {
        const message = "Daily backup failed. Tuki cannot access the daily backup preference.";
        publish({ kind: "backup", reason: "preference", message });
        throw new Error(message);
      })
      .finally(() => {
        if (pending === result) pending = undefined;
      });
    pending = result;
    return result;
  }
  const tick = () =>
    void daily("scheduled").catch(() => console.warn("Could not check daily backups."));
  tick();
  setInterval(tick, 60 * 60 * 1000).unref();
  function watch(viewer: Electron.WebContents) {
    if (!viewers.has(viewer)) {
      viewers.add(viewer);
      viewer.once("destroyed", () => viewers.delete(viewer));
    }
    // A pending startup check is not confirmation that the last failure cleared.
    if (checked) viewer.send("backup:warning", warning);
  }
  return { dataDir, daily, watch };
}

export function installBackups(
  win: BrowserWindow,
  { dataDir, daily, watch }: ReturnType<typeof startBackups>,
) {
  const handle = mainFrameHandler(win.webContents);
  let selected: { id: string; path: string; digest: string } | undefined;
  let restored: string | undefined;
  let restoring: Promise<string | undefined> | undefined;
  let opening = false;
  handle("backup:watch", () => watch(win.webContents));
  handle("backup:daily", (_event, enabled) => daily(z.boolean().optional().parse(enabled)));
  handle("backup:export", async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: "Export unencrypted Tuki backup",
      defaultPath: "Tuki-" + today() + ".tuki",
      filters,
    });
    if (canceled || !filePath) return;
    const existing = await lstat(filePath).catch((error) => {
      if (error.code !== "ENOENT")
        throw new Error("Tuki cannot check this file. Check its permissions.");
    });
    if (existing) {
      // The save dialog doesn't tell us whether it prompted, or which file
      // existed then. Confirm the version the server can check before rename.
      const stamp = z.string().parse(await run(dataDir, "identify", filePath));
      const { response } = await dialog.showMessageBox(win, {
        type: "warning",
        message: "Replace this file with an unencrypted backup?",
        detail: filePath,
        buttons: ["Cancel", "Replace"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response !== 1) return;
      await run(dataDir, "replace", filePath, stamp);
    } else {
      await run(dataDir, "export", filePath);
    }
    return filePath;
  });
  handle("backup:review", async () => {
    selected = undefined;
    const { filePaths } = await dialog.showOpenDialog(win, {
      title: "Review Tuki backup",
      filters,
      properties: ["openFile"],
    });
    const path = filePaths[0];
    if (!path) return;
    const { digest, ...counts } = summary.parse(await run(dataDir, "review", path));
    selected = { id: randomUUID(), path, digest };
    return { ...counts, id: selected.id, name: basename(path) };
  });
  async function restore(review: { path: string; digest: string }) {
    const { filePaths } = await dialog.showOpenDialog(win, {
      title: "Choose a parent folder for a new Tuki profile",
      buttonLabel: "Restore into new profile",
      properties: ["openDirectory", "createDirectory"],
    });
    if (!filePaths[0]) return;
    const result = await run(dataDir, "restore", review.path, review.digest, filePaths[0]);
    restored = z.object({ profile: z.string() }).parse(result).profile;
    return restored;
  }
  handle("backup:restore", (_event, id) => {
    if (restoring) throw new Error("A restore is already in progress.");
    if (!selected || selected.id !== id) throw new Error("Review the backup again.");
    restoring = restore(selected).finally(() => {
      restoring = undefined;
    });
    selected = undefined;
    return restoring;
  });
  // The native operation survives leaving Settings and reloading the renderer.
  handle("backup:restored", async () => {
    await restoring;
    return restored;
  });
  handle("backup:open", async (_event, expected) => {
    if (restoring || opening || !restored || restored !== expected)
      throw new Error("Restore a backup first.");
    const profile = restored;
    opening = true;
    try {
      const child = spawn(
        process.execPath,
        ["--user-data-dir=" + profile, ...(app.isPackaged ? [] : [app.getAppPath()])],
        {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
          env: backupEnvironment(profile),
        },
      );
      await once(child, "spawn");
      child.unref();
      if (restored === profile) restored = undefined;
    } catch {
      throw new Error("Could not open the restored profile.");
    } finally {
      opening = false;
    }
  });
}

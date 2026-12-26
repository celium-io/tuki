import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { app, dialog, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { DailyBackup } from "@tuki/client/shared/platform";
import { runtime } from "./server";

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
  operation: "export" | "review" | "restore",
  ...args: string[]
): Promise<unknown> {
  try {
    const { stdout } = await promisify(execFile)(runtime.server, ["--backup", operation, ...args], {
      windowsHide: true,
      env: backupEnvironment(dataDir),
      maxBuffer: 4 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch {
    throw new Error(
      {
        export:
          "Could not save the backup. Choose a new filename on a writable local drive with hard link support. The limit is 256 MiB.",
        review: "Cannot read this backup. Choose a complete Tuki v1 file up to 256 MiB.",
        restore:
          "Could not restore the reviewed file. Review it again and choose a writable local folder.",
      }[operation],
    );
  }
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

export function startBackups(dataDir: string) {
  const directory = join(dataDir, "backups");
  const preference = join(dataDir, "daily-backup");
  let pending: Promise<DailyBackup> | undefined;
  async function check(change?: boolean): Promise<DailyBackup> {
    if (change !== undefined) await writeFile(preference, change ? "on" : "off", { mode: 0o600 });
    const enabled = await readFile(preference, "utf8").then(
      (value) => value === "on",
      (error) => {
        if (error.code === "ENOENT") return false;
        throw new Error("Could not read the daily backup preference.");
      },
    );
    const path = join(directory, today() + ".tuki");
    if (enabled) {
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const exists = await stat(path).then(
          () => true,
          () => false,
        );
        // Never overwrite even an unreadable daily copy. Surface the failure in Settings.
        await run(dataDir, exists ? "review" : "export", path);
      } catch {
        return {
          enabled,
          directory,
          error: "Daily backup failed. Check free space, folder permissions and today’s file.",
        };
      }
    }
    return { enabled, directory, saved: enabled ? path : undefined };
  }
  function daily(enabled?: boolean): Promise<DailyBackup> {
    if (pending) return enabled === undefined ? pending : pending.then(() => daily(enabled));
    pending = check(enabled).finally(() => {
      pending = undefined;
    });
    return pending;
  }
  const tick = () => void daily().catch(() => console.warn("Could not check daily backups."));
  tick();
  setInterval(tick, 60 * 60 * 1000).unref();
  return { dataDir, daily };
}

export function installBackups(
  win: BrowserWindow,
  trusted: (event: IpcMainInvokeEvent) => void,
  { dataDir, daily }: ReturnType<typeof startBackups>,
) {
  const ipc = win.webContents.ipc;
  let selected: { id: string; path: string; digest: string } | undefined;
  let restored: string | undefined;
  let restoring: Promise<string | undefined> | undefined;
  let opening = false;
  ipc.handle("backup:daily", (event, enabled) => {
    trusted(event);
    return daily(z.boolean().optional().parse(enabled));
  });
  ipc.handle("backup:export", async (event) => {
    trusted(event);
    const { filePath } = await dialog.showSaveDialog(win, {
      title: "Export unencrypted Tuki backup",
      defaultPath: "Tuki-" + today() + ".tuki",
      filters,
    });
    if (!filePath) return;
    await run(dataDir, "export", filePath);
    return filePath;
  });
  ipc.handle("backup:review", async (event) => {
    trusted(event);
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
  ipc.handle("backup:restore", (event, id) => {
    trusted(event);
    if (restoring) throw new Error("A restore is already in progress.");
    if (!selected || selected.id !== id) throw new Error("Review the backup again.");
    restoring = restore(selected).finally(() => {
      restoring = undefined;
    });
    selected = undefined;
    return restoring;
  });
  // The native operation survives leaving Settings and reloading the renderer.
  ipc.handle("backup:restored", async (event) => {
    trusted(event);
    await restoring;
    return restored;
  });
  ipc.handle("backup:open", async (event, expected) => {
    trusted(event);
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

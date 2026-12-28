import type { Platform } from "@tuki/client/shared/platform";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { before, describe, test } from "node:test";
import { useServer, request } from "@tuki/testing/workspace-rpc";

useServer();

// Keep the real backup CLI and database. Only the native dialogs and the
// second application launch need stand-ins in the Node suite.
export { execFile } from "node:child_process";
export const runtime = {
  server:
    process.env.TUKI_SERVER_BIN ||
    resolve("../../target/debug", process.platform === "win32" ? "tuki-server.exe" : "tuki-server"),
};
let dataDir: string;
export const app = { isPackaged: false, getAppPath: () => resolve(".") };
export const dialog = {
  showSaveDialog: async () => ({ filePath: join(dataDir, "manual.tuki") }),
  showMessageBox: async () => ({ response: 1 }),
  showOpenDialog: async (_: unknown, { properties }: { properties: string[] }) => ({
    filePaths: [properties.includes("openFile") ? join(dataDir, "manual.tuki") : dataDir],
  }),
};
type LaunchOptions = { env: NodeJS.ProcessEnv };
const launches: { exe: string; args: string[]; options: LaunchOptions; child: EventEmitter }[] = [];
export function spawn(exe: string, args: string[], options: LaunchOptions) {
  const child = Object.assign(new EventEmitter(), { unref() {} });
  launches.push({ exe, args, options, child });
  return child;
}

describe("native backup commands", () => {
  type Backups = Omit<NonNullable<Platform["backups"]>, "onDailyError">;
  type Handler = (frame: object, ...args: unknown[]) => unknown;
  const handlers = new Map<string, Handler>();
  const frame = {};
  async function invoke<K extends keyof Backups>(name: K, ...args: Parameters<Backups[K]>) {
    const handler = handlers.get("backup:" + name);
    assert.ok(handler, "Missing backup handler for " + name);
    return handler(frame, ...args) as ReturnType<Backups[K]>;
  }

  before(async () => {
    ({ root: dataDir } = await request({ type: "projects" }));
    const hooks = registerHooks({
      resolve(spec, context, next) {
        if (context.parentURL?.endsWith("/src/main/backups.ts")) {
          if (["electron", "./server", "node:child_process"].includes(spec))
            return next(import.meta.url, context);
        }
        return next(spec, context);
      },
    });
    const { startBackups, installBackups } = await import("../src/main/backups.ts");
    hooks.deregister();
    const ipc = { handle: (name: string, handler: Handler) => handlers.set(name, handler) };
    installBackups(
      { webContents: { ipc } } as unknown as Electron.BrowserWindow,
      (event) => assert.equal(event, frame),
      startBackups(dataDir),
    );
  });

  test("daily checks keep the first copy and report damage without overwriting it", async (t) => {
    assert.equal((await invoke("daily")).enabled, false);
    const id = randomUUID();
    const draft = {
      format: 1,
      name: "Library",
      collections: [
        {
          id: "books",
          fields: [{ id: "title", label: "Title", required: true, kind: { type: "text" } }],
        },
      ],
      views: [{ id: "shelf", collection: "books", layout: "list", fields: ["title"], actions: [] }],
    };
    using source = new DatabaseSync(join(dataDir, "tuki.sqlite3"));
    source
      .prepare("INSERT INTO apps(id,name,revision,draft) VALUES(?,?,1,?)")
      .run(id, draft.name, JSON.stringify(draft));
    const { saved } = await invoke("daily", true);
    assert.ok(saved);
    source.prepare("DELETE FROM apps WHERE id=?").run(id);
    const bytes = readFileSync(saved);
    await request({ type: "preferences", changes: { fontSize: 19 } });
    assert.equal((await invoke("daily")).saved, saved);
    assert.deepEqual(readFileSync(saved), bytes);
    t.mock.method(
      dialog,
      "showOpenDialog",
      async (_: unknown, { properties }: { properties: string[] }) => ({
        filePaths: [properties.includes("openFile") ? saved : dataDir],
      }),
    );
    const review = await invoke("review");
    assert.ok(review);
    const restored = await invoke("restore", review.id);
    assert.ok(restored);
    using copy = new DatabaseSync(join(restored, "tuki.sqlite3"), { readOnly: true });
    const row = copy.prepare("SELECT draft FROM apps WHERE id=?").get(id);
    assert.deepEqual(JSON.parse(String(row?.draft)), draft);
    writeFileSync(saved, "damaged");
    assert.match((await invoke("daily")).error ?? "", /Daily backup failed.*not a Tuki backup/i);
    assert.equal((await invoke("daily", false)).enabled, false);
    assert.equal(readFileSync(saved, "utf8"), "damaged");
  });

  test("a save path alone never authorizes replacing an unexpected file", async (t) => {
    const path = join(dataDir, "arrived.tuki");
    t.mock.method(dialog, "showSaveDialog", async () => {
      writeFileSync(path, "new arrival");
      return { canceled: false, filePath: path };
    });
    const confirm = t.mock.method(
      dialog,
      "showMessageBox",
      async (_: unknown, opts: Electron.MessageBoxOptions) => {
        assert.equal(opts.defaultId, opts.cancelId);
        assert.ok(opts.detail?.includes(path));
        return { response: opts.cancelId };
      },
    );
    assert.equal(await invoke("export"), undefined);
    assert.equal(confirm.mock.callCount(), 1);
    assert.equal(readFileSync(path, "utf8"), "new arrival");
  });

  test("replacement refuses both edits and a different file of the same size and timestamp", async (t) => {
    const path = join(dataDir, "changed.tuki");
    const date = new Date("2026-01-02T03:04:00Z");
    t.mock.method(dialog, "showSaveDialog", async () => ({ canceled: false, filePath: path }));
    let swap = false;
    t.mock.method(dialog, "showMessageBox", async () => {
      if (swap) renameSync(path, path + ".original");
      writeFileSync(path, swap ? "first" : "other");
      utimesSync(path, date, date);
      return { response: 1 };
    });
    for (swap of [false, true]) {
      writeFileSync(path, "first");
      utimesSync(path, date, date);
      await assert.rejects(invoke("export"), /file changed/i);
      assert.equal(readFileSync(path, "utf8"), swap ? "first" : "other");
    }
  });

  test("manual replacement needs a selected backup and reviews distinguish damaged, newer and unrelated files", async (t) => {
    const path = join(dataDir, "replace.tuki");
    let canceled = false;
    t.mock.method(dialog, "showSaveDialog", async () => ({ canceled, filePath: path }));
    t.mock.method(dialog, "showOpenDialog", async () => ({ filePaths: [path] }));
    await invoke("export");
    const first = readFileSync(path, "utf8");
    await request({ type: "preferences", changes: { fontSize: 17 } });
    canceled = true;
    assert.equal(await invoke("export"), undefined);
    assert.equal(readFileSync(path, "utf8"), first);
    canceled = false;
    await invoke("export");
    assert.match(readFileSync(path, "utf8"), /"fontSize":17/);
    assert.ok(await invoke("review"));
    writeFileSync(path, first.slice(0, -8));
    await assert.rejects(invoke("review"), /damaged or incomplete/);
    writeFileSync(path, first.replace(/^TUKI-BACKUP \d+/, "TUKI-BACKUP 99"));
    await assert.rejects(invoke("review"), /newer version/);
    writeFileSync(path, "untrusted raw text");
    await assert.rejects(invoke("review"), /not a Tuki backup/);
  });

  test("only a successful launch consumes the reviewed profile and neither inherits signing or phone settings", async (t) => {
    const source = {
      Tuki_Workflow_Keys_File: join(dataDir, "source-keys.json"),
      Tuki_Remote_Origin: "https://phone.example",
      Tuki_Remote_Port: "39817",
      Tuki_Push_Relay_File: join(dataDir, "test-relay.json"),
    };
    for (const [key, value] of Object.entries(source)) {
      const original = process.env[key];
      t.after(() => {
        if (original === undefined) delete process.env[key];
        else process.env[key] = original;
      });
      process.env[key] = value;
    }
    assert.equal(await invoke("export"), join(dataDir, "manual.tuki"));
    const review = await invoke("review");
    assert.ok(review);
    assert.equal(review.name, "manual.tuki");
    await assert.rejects(invoke("restore", "stale"), /Review the backup again/);
    const profile = await invoke("restore", review.id);
    assert.ok(profile);
    assert.ok(existsSync(join(profile, "tuki.sqlite3")));
    await assert.rejects(invoke("restore", review.id), /Review the backup again/);
    await assert.rejects(invoke("open", dataDir), /Restore a backup first/);
    assert.equal(launches.length, 0);

    const failed = invoke("open", profile);
    await assert.rejects(invoke("open", profile), /Restore a backup first/);
    assert.equal(launches.length, 1);
    launches[0]!.child.emit("error", new Error("private path"));
    await assert.rejects(failed, { message: "Could not open the restored profile." });
    assert.equal(await invoke("restored"), profile);
    const retry = invoke("open", profile);
    assert.equal(launches.length, 2);
    const { exe, args, options, child } = launches[1]!;
    assert.equal(exe, process.execPath);
    assert.deepEqual(args, ["--user-data-dir=" + profile, app.getAppPath()]);
    assert.equal(options.env.TUKI_DATA_DIR, profile);
    child.emit("spawn");
    await retry;
    for (const launch of launches) {
      const names = Object.keys(launch.options.env).map((name) => name.toUpperCase());
      for (const [key, value] of Object.entries(source)) {
        assert.equal(names.includes(key.toUpperCase()), false, "restored profile inherited " + key);
        assert.equal(process.env[key], value);
      }
    }
    assert.equal(await invoke("restored"), undefined);
    await assert.rejects(invoke("open", profile), /Restore a backup first/);
    assert.equal(launches.length, 2);
  });

  test("a packaged restore runs the installed executable and uses only the restored projects", async (t) => {
    const workspace = process.env.TUKI_WORKSPACE;
    app.isPackaged = true;
    process.env.TUKI_WORKSPACE = join(dataDir, "unrelated");
    t.after(() => {
      app.isPackaged = false;
      if (workspace === undefined) delete process.env.TUKI_WORKSPACE;
      else process.env.TUKI_WORKSPACE = workspace;
    });
    const path = join(dataDir, "installed.tuki");
    t.mock.method(dialog, "showSaveDialog", async () => ({ filePath: path }));
    t.mock.method(
      dialog,
      "showOpenDialog",
      async (_: unknown, { properties }: { properties: string[] }) => ({
        filePaths: [properties.includes("openFile") ? path : dataDir],
      }),
    );
    assert.equal(await invoke("export"), path);
    const review = await invoke("review");
    assert.ok(review);
    const profile = await invoke("restore", review.id);
    assert.ok(profile);
    const opened = invoke("open", profile);
    const { exe, args, options, child } = launches.at(-1)!;
    assert.equal(exe, process.execPath);
    assert.deepEqual(args, ["--user-data-dir=" + profile]);
    assert.equal(options.env.TUKI_DATA_DIR, profile);
    assert.equal(options.env.TUKI_WORKSPACE, undefined);
    child.emit("spawn");
    await opened;
  });
});

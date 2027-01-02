import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { registerHooks } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { WorkspaceCommand } from "@tuki/protocol";
import { connectViewer, waitForViewer } from "@tuki/testing/workspace-rpc";
import { after, before, test, type TestContext } from "node:test";
import { launchServer, sourceRuntime } from "../src/main/launcher.ts";
import metadata from "../package.json" with { type: "json" };
import { clearPhoneHostSettings } from "@tuki/testing/server-environment";
import { checkWebHost } from "@tuki/testing/web-host";

// Use the actual launcher, server and adapter transport. Only the Electron shell
// and provider accounts are replaced. No developer command may satisfy this launch.
let root: string, profile: string;
let choice: { canceled: boolean; filePaths: string[] } | undefined;
let hooks: ReturnType<typeof registerHooks>;
const paths = new Map<string, string>();
const exe = process.platform === "win32" ? ".exe" : "";
const bundledNode = "runtime/node" + exe;
export const app = {
  isPackaged: true,
  commandLine: {
    getSwitchValue: (name: string) => {
      assert.equal(name, "user-data-dir");
      return profile;
    },
  },
  getVersion: () => metadata.version,
  getPath: (name: string) => {
    assert.equal(name, "appData");
    return root;
  },
  setPath: (name: string, value: string) => paths.set(name, value),
};
export const dialog = {
  showOpenDialog: (options: { properties: string[]; title: string }) => {
    assert.deepEqual(options.properties, ["openDirectory"]);
    assert.match(options.title, /trust/);
    assert.ok(choice, "unexpected project picker");
    const selected = choice;
    choice = undefined;
    return selected;
  },
};
export function executable() {
  assert.fail("looked for system Node");
}

before(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "tuki installed ")));
  // Even a broken profile override must not create scratch folders in the user's home.
  process.env.HOME = process.env.USERPROFILE = join(root, "Home");
  await mkdir(process.env.HOME);
  assert.equal(homedir(), process.env.HOME);
  delete process.env.TUKI_MANAGED_HOME;
  Object.assign(process, { resourcesPath: join(root, "Tuki", "resources") });
  const binary =
    process.env.TUKI_SERVER_BIN ||
    resolve("../../target/debug", process.platform === "win32" ? "tuki-server.exe" : "tuki-server");
  async function stage(file: string, source: string | null, text = "") {
    const target = join(process.resourcesPath, file);
    await mkdir(dirname(target), { recursive: true });
    if (source) await link(source, target).catch(() => copyFile(source, target));
    else await writeFile(target, text);
  }
  await stage("server/tuki-server" + exe, binary);
  await stage(bundledNode, process.execPath);
  await stage("runtime/node_modules/npm/bin/npm-cli.js", null, "");
  // A desktop-only installation can run without a web bundle.
  delete process.env.TUKI_WORKSPACE;
  delete process.env.TUKI_DATA_DIR;
  clearPhoneHostSettings(process.env);
  // The real launcher passes this environment to the server and its agents.
  // See server-environment.ts. This process keeps its own coverage directory.
  delete process.env.NODE_V8_COVERAGE;
  process.env.TUKI_CLAUDE_ADAPTER =
    process.env.TUKI_CODEX_ADAPTER =
    process.env.TUKI_SERVER_BIN =
      join(root, "invalid");
  hooks = registerHooks({
    resolve(spec, context, next) {
      if (context.parentURL?.endsWith("/src/main/server.ts")) {
        if (["electron", "./registry"].includes(spec)) return next(import.meta.url, context);
        if (spec === "./launcher")
          return next(new URL("../src/main/launcher.ts", import.meta.url).href, context);
      }
      return next(spec, context);
    },
  });
});
after(async () => {
  hooks?.deregister();
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function desktop(name?: string) {
  profile = name ? join(root, name) : "";
  const { configureProfile, runtime, startServer } = await import("../src/main/server.ts");
  paths.clear();
  const dataDir = configureProfile();
  assert.equal(paths.get("userData"), dataDir);
  assert.equal(paths.get("sessionData"), dataDir);
  return {
    dataDir,
    runtime,
    startServer: (reason?: "launch" | "restart") => startServer(dataDir, reason),
  };
}

type Desktop = Awaited<ReturnType<typeof desktop>>;
async function connect(
  t: TestContext,
  main: Desktop,
  {
    reason,
    selected,
    lastSaved,
  }: { reason?: "launch" | "restart"; selected?: string; lastSaved?: string } = {},
) {
  const server = await main.startServer(reason);
  assert.ok(server?.stop);
  const { url, token } = await server.endpoint();
  const socket = new WebSocket(url);
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    socket.close();
    assert.ok(server?.stop);
    const stopped = server.stop();
    assert.equal(server.stop(), stopped);
    await stopped;
    assert.equal(existsSync(join(main.dataDir, "running.json")), false);
  }
  t.after(close);
  const viewer = await connectViewer(socket, { token, selected, lastSaved });
  return {
    url,
    endpoint: server.endpoint,
    warning: server.warning,
    view: viewer.views[0],
    views: viewer.views,
    close,
    request<C extends WorkspaceCommand>(command: C) {
      return waitForViewer(AbortSignal.timeout(15000), viewer.request(command));
    },
  };
}

test("only a packaged launch can claim the installer's context review, once", async () => {
  const { takeContextReview } = await import("../src/main/server.ts");
  const pending = join(process.resourcesPath, "review-contexts.pending");
  const claim = join(process.resourcesPath, "review-contexts.claim");
  assert.equal(await takeContextReview(), undefined);
  assert.equal(existsSync(claim), false);
  await mkdir(pending);
  app.isPackaged = false;
  try {
    assert.equal(await takeContextReview(), undefined);
    assert.equal(existsSync(pending), true);
  } finally {
    app.isPackaged = true;
  }
  // A second process may already own the claim. It alone may remove either directory.
  await mkdir(claim);
  assert.equal(await takeContextReview(), undefined, "another launch owns the review");
  assert.equal(existsSync(pending), true);
  assert.equal(existsSync(claim), true);
  await rmdir(claim);
  for (let round = 0; round < 16; round++) {
    if (round) await mkdir(pending);
    const claims = await Promise.all(Array.from({ length: 8 }, () => takeContextReview()));
    assert.deepEqual(
      claims.filter((result) => result !== undefined),
      ["review-contexts"],
    );
    assert.equal(existsSync(pending), false);
    assert.equal(existsSync(claim), false);
  }
  await mkdir(pending);
  await writeFile(join(pending, "keep.txt"), "User file");
  assert.equal(await takeContextReview(), undefined);
  assert.equal(readFileSync(join(pending, "keep.txt"), "utf8"), "User file");
  assert.equal(existsSync(claim), false);
});

for (const custom of [false, true]) {
  test(`first run opens No Project without a picker in a ${custom ? "custom" : "default"} profile`, async (t) => {
    const main = await desktop(custom ? "isolated first run" : undefined);
    if (!custom) assert.equal(main.dataDir, join(root, "@tuki", "desktop"));
    const managed = custom ? join(main.dataDir, "managed") : join(homedir(), ".tuki");
    const first = await connect(t, main);
    const { selected, threads, projectFolders } = first.view;
    const scratch = threads[selected]!.workspace;
    assert.equal(dirname(scratch), join(managed, "scratch"));
    assert.deepEqual(projectFolders, [
      { id: null, name: "No Project", primary: false, kind: "scratch", root: scratch },
    ]);
    const [projects, agents] = await Promise.all([
      first.request({ type: "projects" }),
      first.request({ type: "agents" }),
    ]);
    assert.deepEqual(agents, []);
    assert.deepEqual(projects, {
      root: scratch,
      projects: [scratch],
    });
    const note = join(scratch, "outline.md");
    await writeFile(note, "Keep this file");
    await first.close();
    const reopened = await connect(t, main);
    assert.equal(reopened.view.selected, selected);
    assert.deepEqual(Object.keys(reopened.view.threads), [selected]);
    assert.deepEqual(reopened.view.projectFolders, projectFolders);
    assert.equal(readFileSync(note, "utf8"), "Keep this file");
  });
}

test("a missing override allows cancel, then reopens the chosen folder from SQLite", async (t) => {
  const main = await desktop("recovery profile");
  process.env.TUKI_WORKSPACE = join(root, "Missing folder");
  t.after(() => {
    delete process.env.TUKI_WORKSPACE;
  });
  choice = { canceled: true, filePaths: [] };
  assert.equal(await main.startServer(), undefined);
  assert.equal(choice, undefined);
  assert.equal(existsSync(join(main.dataDir, "running.json")), false);
  const db = new DatabaseSync(join(main.dataDir, "tuki.sqlite3"), { readOnly: true });
  try {
    assert.deepEqual(db.prepare("SELECT root FROM projects").all(), []);
    assert.deepEqual(db.prepare("SELECT id FROM threads").all(), []);
  } finally {
    db.close();
  }
  const project = join(root, "Example project");
  await mkdir(project);
  choice = { canceled: false, filePaths: [project] };
  const first = await connect(t, main);
  delete process.env.TUKI_WORKSPACE;
  assert.equal(choice, undefined);
  assert.deepEqual(await first.request({ type: "projects" }), {
    root: project,
    projects: [project],
  });
  const page = await fetch(new URL("/", first.url.replace("ws:", "http:")));
  assert.equal(page.status, 404);
  assert.ok(!existsSync(join(main.dataDir, "web.json")));
  const threadId = first.view.selected;
  const selected = first.view.threads[threadId];
  assert.ok(selected);
  assert.deepEqual(first.view.builtinProviders, []);
  assert.deepEqual(first.view.agents, []);
  assert.equal(existsSync(join(process.resourcesPath, "adapters")), false);
  await first.close();
  const browser = join(process.resourcesPath, "web");
  await mkdir(join(browser, "dist"), { recursive: true });
  await copyFile(resolve(import.meta.dirname, "../../web/host.ts"), join(browser, "host.ts"));
  await writeFile(join(browser, "dist", "index.html"), "<title>Packaged client</title>");
  t.after(() => rm(browser, { recursive: true, force: true, maxRetries: 4 }));
  const second = await connect(t, main);
  const viewer = await main.startServer();
  const address = (await viewer?.endpoint())?.browserOrigin;
  assert.ok(address);
  assert.equal(await (await fetch(address)).text(), "<title>Packaged client</title>");
  assert.deepEqual(await second.request({ type: "projects" }), {
    root: project,
    projects: [project],
  });
  assert.equal(second.view.selected, first.view.selected);
  await second.close();
  const replacement = join(root, "Moved project");
  await rename(project, replacement);
  // An automatic restart can overlap quit. Only a fresh launch may open a picker.
  await assert.rejects(main.startServer("restart"), /Reopen Tuki and choose a project/);
  assert.equal(existsSync(join(main.dataDir, "running.json")), false);
  choice = { canceled: false, filePaths: [replacement] };
  const moved = await connect(t, main);
  assert.equal(moved.view.threads[moved.view.selected]!.workspace, replacement);
  assert.equal(moved.view.threads[first.view.selected]!.workspace, project);
});

test("a source profile override also isolates Electron storage before launch", async (t) => {
  const { configureProfile } = await import("../src/main/server.ts");
  t.mock.property(app, "isPackaged", false);
  t.mock.method(app, "getPath", () => join(root, "default source profile"));
  process.env.TUKI_DATA_DIR = join(root, "custom source profile");
  t.after(() => {
    delete process.env.TUKI_DATA_DIR;
  });
  profile = "";
  paths.clear();
  assert.equal(configureProfile(), process.env.TUKI_DATA_DIR);
  assert.equal(paths.get("userData"), process.env.TUKI_DATA_DIR);
  assert.equal(paths.get("sessionData"), process.env.TUKI_DATA_DIR);
  profile = join(root, "explicit source profile");
  assert.equal(configureProfile(), profile);
  assert.equal(paths.get("userData"), profile);
  assert.equal(paths.get("sessionData"), profile);
});

test("the startup picker cannot register a private project context as a working folder", async (t) => {
  const main = await desktop("managed folders");
  process.env.TUKI_WORKSPACE = join(root, "Missing folder");
  t.after(() => {
    delete process.env.TUKI_WORKSPACE;
  });
  const context = join(main.dataDir, "managed", "projects", "orchard", "context");
  await mkdir(context, { recursive: true });
  choice = { canceled: false, filePaths: [context] };
  await assert.rejects(async () => {
    const server = await main.startServer();
    await server?.stop?.();
  }, /selected folder is unavailable/);
  assert.equal(choice, undefined);
  const project = join(root, "Orchard");
  await mkdir(project);
  choice = { canceled: false, filePaths: [project] };
  const { view } = await connect(t, main);
  assert.deepEqual(view.projects, [project]);
  assert.deepEqual(Object.keys(view.threads), [view.selected]);
  assert.equal(view.threads[view.selected]!.workspace, project);
});

for (const mode of ["--user-data-dir", "TUKI_DATA_DIR", "both"]) {
  test(`packaged No Project stays in its own profile and reopens with ${mode}`, async (t) => {
    const project = join(root, mode + " project");
    await mkdir(project);
    process.env.TUKI_WORKSPACE = project;
    if (mode !== "--user-data-dir") process.env.TUKI_DATA_DIR = join(root, mode + " data");
    t.after(() => {
      delete process.env.TUKI_DATA_DIR;
      delete process.env.TUKI_WORKSPACE;
    });
    const main = await desktop(mode === "TUKI_DATA_DIR" ? undefined : mode + " profile");
    assert.equal(main.dataDir, profile || process.env.TUKI_DATA_DIR);
    const first = await connect(t, main);
    const [original] = first.view.projectFolders;
    assert.ok(original);
    assert.equal(original.kind, "external");
    assert.equal(original.root, project);
    assert.ok(original.id);
    const draft = "Keep these notes";
    await first.request({ type: "newScratch", provider: null, draft });
    const created = () =>
      first.views.find((v) => v.selected !== first.view.selected && v.projectFolders);
    await t.waitFor(() => assert.ok(created()));
    const snapshot = created();
    assert.ok(snapshot?.threads);
    const { selected, threads, projectFolders } = snapshot;
    const scratch = threads[selected]!.workspace;
    assert.equal(dirname(scratch), join(main.dataDir, "managed", "scratch"));
    assert.equal(threads[selected]!.draft, draft);
    assert.deepEqual(projectFolders, [
      original,
      { id: null, name: "No Project", primary: false, kind: "scratch", root: scratch },
    ]);
    const note = join(scratch, "outline.md");
    await writeFile(note, "Keep this file");
    await first.close();
    // The scratch conversation must suffice even when the original project is offline.
    delete process.env.TUKI_WORKSPACE;
    await rename(project, project + " moved");
    const reopened = await connect(t, main, { selected });
    assert.equal(reopened.view.selected, selected);
    assert.equal(reopened.view.threads[selected]!.workspace, scratch);
    assert.equal(reopened.view.threads[selected]!.draft, draft);
    assert.equal(reopened.view.threads[first.view.selected]!.workspace, project);
    assert.equal(Object.keys(reopened.view.threads).length, 2);
    assert.deepEqual(reopened.view.projectFolders, projectFolders);
    assert.deepEqual(await reopened.request({ type: "projects" }), {
      root: scratch,
      projects: [project, scratch],
    });
    assert.equal(readFileSync(note, "utf8"), "Keep this file");
    if (mode === "both") {
      assert.ok(process.env.TUKI_DATA_DIR);
      assert.equal(existsSync(process.env.TUKI_DATA_DIR), false);
    }
  });
}

async function archive(viewer: Awaited<ReturnType<typeof connect>>, threadId: string) {
  const { review } = await viewer.request({ type: "threadImpact", threadId, archive: true });
  assert.ok(review);
  await viewer.request({
    type: "thread",
    threadId,
    action: { type: "setArchived", archived: true, review },
  });
}

test("an archived scratch folder is never reused for a new conversation when a project goes offline", async (t) => {
  const main = await desktop("archived scratch");
  const project = join(root, "Temporary project");
  await mkdir(project);
  process.env.TUKI_WORKSPACE = project;
  t.after(() => {
    delete process.env.TUKI_WORKSPACE;
  });
  const first = await connect(t, main);
  delete process.env.TUKI_WORKSPACE;
  await first.request({ type: "newScratch", provider: null, draft: "Original notes" });
  const created = () =>
    first.views.find((v) => v.selected !== first.view.selected && v.projectFolders);
  await t.waitFor(() => assert.ok(created()));
  const snapshot = created();
  assert.ok(snapshot?.threads);
  const { selected, threads } = snapshot;
  const old = threads[selected]!.workspace;
  await writeFile(join(old, "notes.md"), "Original file");
  await archive(first, selected);
  await first.close();
  await rename(project, project + " moved");

  const { view, close } = await connect(t, main);
  const fresh = view.threads[view.selected]!.workspace;
  assert.equal(dirname(fresh), join(main.dataDir, "managed", "scratch"));
  assert.notEqual(fresh, old);
  assert.equal(view.threads[selected]!.archived, true);
  assert.equal(view.threads[selected]!.draft, "Original notes");
  assert.equal(readFileSync(join(old, "notes.md"), "utf8"), "Original file");
  assert.equal(existsSync(join(fresh, "notes.md")), false);
  await close();

  // A newer but offline project must not create another scratch chat on every restart.
  setUpdated(main, first.view.selected, Date.now() + 86400000);
  for (const remembered of [view.selected, undefined]) {
    const reopened = await connect(t, main, { selected: remembered });
    assert.equal(reopened.view.selected, view.selected);
    assert.deepEqual(reopened.view.projectFolders, view.projectFolders);
    assert.equal(Object.keys(reopened.view.threads).length, 3);
    await reopened.close();
  }
});

// A restored profile can come from a machine with a clock ahead of ours.
function setUpdated(main: Desktop, id: string, time: number) {
  const db = new DatabaseSync(join(main.dataDir, "tuki.sqlite3"));
  try {
    // Bind an integer, as Rust does. A JS number would write JSON with a decimal point.
    const row = db
      .prepare(
        "UPDATE threads SET data=json_set(data, '$.updated', ?) WHERE id=? RETURNING json_type(data, '$.updated') AS kind",
      )
      .get(BigInt(time), id);
    assert.ok(row);
    assert.equal(row.kind, "integer");
  } finally {
    db.close();
  }
}

test("a workspace override preserves the selected saved chat in that folder", async (t) => {
  const main = await desktop("same folder");
  const project = join(root, "Selected project");
  await mkdir(project);
  process.env.TUKI_WORKSPACE = project;
  t.after(() => {
    delete process.env.TUKI_WORKSPACE;
  });
  const first = await connect(t, main);
  const selected = first.view.selected;
  await first.request({
    type: "newThread",
    root: project,
    parentId: null,
    provider: null,
    draft: "Newer notes",
  });
  await t.waitFor(() => assert.notEqual(first.views.at(-1)!.selected, selected));
  const newer = first.views.at(-1)!.selected;
  await first.close();
  setUpdated(main, newer, Date.now() + 86400000);
  const reopened = await connect(t, main, { selected });
  assert.equal(reopened.view.selected, selected);
  assert.equal(reopened.view.threads[newer]!.draft, "Newer notes");
  await archive(reopened, selected);
  await reopened.close();
  const fallback = await connect(t, main, { selected });
  assert.equal(fallback.view.selected, newer);
});

test("a replacement picked for a missing override opens that folder even with other projects", async (t) => {
  const main = await desktop("multiple projects");
  const first = join(root, "First project");
  const next = join(root, "Next project");
  await mkdir(first);
  await mkdir(next);
  process.env.TUKI_WORKSPACE = first;
  t.after(() => {
    delete process.env.TUKI_WORKSPACE;
  });
  const old = await connect(t, main);
  await old.close();
  setUpdated(main, old.view.selected, Date.now() + 86400000);
  process.env.TUKI_WORKSPACE = join(root, "missing override");
  choice = { canceled: false, filePaths: [next] };
  const opened = await connect(t, main);
  assert.equal(opened.view.threads[opened.view.selected]!.workspace, next);
  assert.equal(opened.view.threads[old.view.selected]!.workspace, first);
  await opened.close();
  process.env.TUKI_WORKSPACE = next;
  const reopened = await connect(t, main, { selected: old.view.selected });
  assert.equal(reopened.view.selected, opened.view.selected);
  await reopened.close();
  // An owned server can restart after the viewer switched away from the launch folder.
  process.env.TUKI_WORKSPACE = first;
  const recovered = await connect(t, main, { reason: "restart", selected: opened.view.selected });
  assert.equal(recovered.view.selected, opened.view.selected);
  await recovered.request({ type: "newScratch", provider: null, draft: "" });
  const blank = () => recovered.views.find((v) => v.threads?.[v.selected]?.transient);
  await t.waitFor(() => assert.ok(blank()));
  await recovered.close();
  // The renderer survives a server crash, but the unsaved composer does not.
  const restored = await connect(t, main, {
    reason: "restart",
    selected: blank()!.selected,
    lastSaved: opened.view.selected,
  });
  assert.equal(restored.view.selected, opened.view.selected);
  assert.equal(restored.view.threads[blank()!.selected], undefined);
  await restored.close();
  // The newest conversation can be in a third project that is now offline.
  const missing = join(root, "Offline project");
  await mkdir(missing);
  process.env.TUKI_WORKSPACE = missing;
  const offline = await connect(t, main);
  await offline.close();
  await rename(missing, join(root, "Renamed project"));
  const reconnect = (selected: string) => connect(t, main, { reason: "restart", selected });
  const stale = await reconnect(offline.view.selected);
  assert.equal(stale.view.selected, old.view.selected);
  await stale.close();
  setUpdated(main, offline.view.selected, Date.now() + 172800000);
  const available = await reconnect(opened.view.selected);
  assert.equal(available.view.selected, opened.view.selected);
  await available.close();
  const fallback = await reconnect(offline.view.selected);
  assert.equal(fallback.view.selected, old.view.selected);
});

test("saved projects skip missing files and a live host must remain compatible on reconnect", async (t) => {
  const main = await desktop("open profile");
  assert.equal(main.dataDir, profile);
  const project = join(root, "Source");
  await mkdir(project);
  const projects = [join(root, "gone"), ".", process.execPath, project];
  await writeFile(join(profile, "projects.json"), JSON.stringify(projects));
  const host = await connect(t, main);
  assert.deepEqual(await host.request({ type: "projects" }), { root: project, projects });
  const viewer = await main.startServer();
  assert.ok(viewer);
  assert.equal((await viewer.endpoint()).url, host.url);
  assert.equal(viewer.stop, undefined, "an attached viewer cannot stop the shared server");
  const file = join(profile, "running.json");
  const info = JSON.parse(readFileSync(file, "utf8"));
  for (const patch of [
    { serverVersion: "0.0.0" },
    { protocolVersion: 0 },
    { protocolVersion: undefined },
  ]) {
    await writeFile(file, JSON.stringify({ ...info, ...patch }));
    await assert.rejects(main.startServer(), /incompatible/);
    await assert.rejects(viewer.endpoint(), /incompatible/);
  }
  assert.deepEqual(await host.request({ type: "projects" }), { root: project, projects });
});

test("desktop follows a browser that starts and stops after the server", async (t) => {
  const main = await desktop("late browser");
  const host = await connect(t, main);
  const attached = await main.startServer();
  assert.ok(attached && !attached.stop);
  const viewers = [host, attached];
  const original = await host.endpoint();
  const file = join(main.dataDir, "web.json");
  async function checkOrigin(expected?: string) {
    for (const source of viewers) {
      const endpoint = await source.endpoint();
      assert.equal(endpoint.url, original.url);
      assert.ok(endpoint.token === original.token, "the API credential changed");
      assert.equal(endpoint.browserOrigin, expected);
    }
  }
  await checkOrigin();
  const web = spawn(
    process.execPath,
    [resolve(import.meta.dirname, "../../web/start.ts"), "--exit-on-stdin-eof"],
    {
      env: {
        ...process.env,
        TUKI_DATA_DIR: main.dataDir,
        TUKI_SERVER_BIN: main.runtime.server,
        TUKI_CLAUDE_ADAPTER: undefined,
        TUKI_CODEX_ADAPTER: undefined,
      },
      stdio: ["pipe", "ignore", "inherit"],
      windowsHide: true,
      timeout: 20000,
    },
  );
  const finished = once(web, "exit");
  let descriptor: { pid: number; serverPid: number; apiPort: number; port: number };
  try {
    await t.waitFor(() => assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, web.pid), {
      timeout: 10000,
    });
    descriptor = JSON.parse(readFileSync(file, "utf8"));
    const origin = "http://127.0.0.1:" + descriptor.port;
    assert.ok((await fetch(origin)).ok);
    await checkOrigin(origin);
    await checkWebHost(file, async () => {
      const owner = await host.endpoint();
      const viewer = await attached.endpoint();
      assert.equal(viewer.url, original.url);
      assert.ok(owner.token === original.token && viewer.token === original.token);
      assert.equal(viewer.browserOrigin, owner.browserOrigin);
      return !!owner.browserOrigin;
    });
  } finally {
    web.stdin.end();
    await finished;
  }
  assert.equal(web.exitCode, 0);
  assert.equal(existsSync(file), false);
  await checkOrigin();
  // A crash can leave a descriptor for a dead host or an earlier server.
  for (const patch of [
    {},
    { pid: process.pid, serverPid: process.pid },
    { pid: process.pid, apiPort: descriptor.port },
    { pid: process.pid, port: descriptor.apiPort },
    { pid: process.pid, port: 65536 },
    { pid: 0 },
  ]) {
    await writeFile(file, JSON.stringify({ ...descriptor, ...patch }));
    await checkOrigin();
  }
  await writeFile(file, "{");
  await checkOrigin();
  assert.equal((await host.request({ type: "projects" })).root, host.view.projectFolders[0]!.root);
});

test("packaged desktop starts and stops its bundled browser with the server", async (t) => {
  const main = await desktop("bundled browser");
  const web = main.runtime.web;
  const page = join(web, "dist/index.html");
  await mkdir(dirname(page), { recursive: true });
  await copyFile(resolve(import.meta.dirname, "../../web/host.ts"), join(web, "host.ts"));
  await writeFile(page, "<title>Example</title>");
  t.after(() => rm(page));
  const host = await connect(t, main);
  const { browserOrigin, url } = await host.endpoint();
  assert.ok(browserOrigin);
  assert.equal(host.warning(), undefined);
  const address = JSON.parse(readFileSync(join(main.dataDir, "web.json"), "utf8"));
  assert.equal(address.launcherPid, process.pid);
  assert.notEqual(address.pid, process.pid);
  const second = spawn(process.execPath, [resolve(import.meta.dirname, "../../web/start.ts")], {
    env: { ...process.env, TUKI_DATA_DIR: main.dataDir, TUKI_SERVER_BIN: main.runtime.server },
    windowsHide: true,
    timeout: 5000,
  });
  const closed = once(second, "close");
  let output = "";
  second.stdout.on("data", (chunk) => (output += chunk));
  await closed;
  assert.equal(second.exitCode, 0);
  const lines = output.trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  assert.ok(lines[0]?.endsWith("tuki pair --local"));
  assert.ok(lines[1] === browserOrigin + "/", "Print the local address without a credential");
  assert.notEqual(new URL(browserOrigin).port, new URL(url).port);
  assert.equal(await (await fetch(browserOrigin)).text(), "<title>Example</title>");
  process.kill(address.pid, "SIGKILL");
  await t.waitFor(
    async () => {
      const next = JSON.parse(readFileSync(join(main.dataDir, "web.json"), "utf8"));
      assert.notEqual(next.pid, address.pid);
      assert.equal(next.serverPid, address.serverPid);
      assert.equal((await host.endpoint()).browserOrigin, browserOrigin);
      assert.equal(host.warning(), undefined);
      assert.equal(await (await fetch(browserOrigin)).text(), "<title>Example</title>");
    },
    { timeout: 10000 },
  );
  await host.close();
  assert.equal(existsSync(join(main.dataDir, "web.json")), false);
});

test("a web child announcing an unverified address leaves the desktop API available", async (t) => {
  const main = await desktop("unverified browser");
  const folder = main.runtime.web;
  const page = join(folder, "dist/index.html");
  await mkdir(dirname(page), { recursive: true });
  await writeFile(page, "Example");
  t.after(() => rm(page));
  await writeFile(
    join(folder, "host.ts"),
    "process.stdin.resume(); console.log(JSON.stringify({port:4321,phoneUnavailable:false}));",
  );
  const owner = await main.startServer();
  assert.ok(owner?.stop);
  t.after(owner.stop);
  assert.equal(owner.warning()?.kind, "web");
  assert.match(owner.warning()?.message ?? "", /offline/);
  const endpoint = await owner.endpoint();
  assert.equal(endpoint.browserOrigin, undefined);
  const health = new URL("/health", endpoint.url.replace("ws:", "http:"));
  assert.equal(await (await fetch(health)).text(), "ok");
  await owner.stop();
  assert.ok(!existsSync(join(main.dataDir, "running.json")));
});

test("an attached desktop observes shutdown without stopping the owner", async (t) => {
  const main = await desktop("attach");
  const host = await connect(t, main);
  const attached = await main.startServer();
  assert.ok(attached && !attached.stop);
  await host.close();
  let ended = false;
  void attached.exited.then(() => (ended = true));
  await t.waitFor(() => assert.ok(ended), { timeout: 5000 });
});

for (const [damage, reason] of [
  ["newer", /newer.*update/i],
  ["row", /conversation/i],
  ["key", /conversation/i],
  ["entry", /conversation/i],
  ["outbox", /conversation/i],
  ["empty", /damaged/i],
  ["foreign0", /database/i],
  ["foreign1", /database/i],
  ["cut", /damaged/i],
  ["wrong", /database/i],
] as const) {
  test("startup explains profile failure: " + damage, async (t) => {
    const main = await desktop("failure-" + damage);
    const host = await connect(t, main);
    await host.close();
    const file = join(main.dataDir, "tuki.sqlite3");
    if (damage === "wrong") await writeFile(file, "not a database");
    else if (damage === "empty") await writeFile(file, "");
    else if (damage.startsWith("foreign")) {
      await rm(file);
      const db = new DatabaseSync(file);
      db.exec("CREATE TABLE other(id TEXT); PRAGMA user_version=" + damage.at(-1));
      db.close();
    } else if (damage === "cut") await writeFile(file, readFileSync(file).subarray(0, 4096));
    else {
      const db = new DatabaseSync(file);
      if (damage === "entry")
        db.exec(
          "INSERT INTO entries SELECT id,0,json_object('threadId',id,'position',1) FROM threads",
        );
      else if (damage === "outbox")
        db.exec(
          "INSERT OR REPLACE INTO outbox SELECT id,json_object('id','different') FROM threads",
        );
      else if (damage === "key")
        db.exec("UPDATE threads SET data=json_set(data,'$.id','different')");
      else
        db.exec(
          damage === "row"
            ? "UPDATE threads SET data='{private-row-sentinel'"
            : "PRAGMA user_version=2",
        );
      db.close();
    }
    const before = readFileSync(file);
    const attempt = main.startServer().then(async (server) => {
      await server?.stop?.();
    });
    await assert.rejects(attempt, (error: Error) => {
      assert.match(error.message, reason);
      assert.ok(error.message.includes(main.dataDir));
      assert.doesNotMatch(error.message, /private-row-sentinel|SqliteFailure/);
      return true;
    });
    assert.deepEqual(readFileSync(file), before);
  });
}

test("blank phone settings stay off on desktop launch and recovery with saved settings", async (t) => {
  const main = await desktop("phones-off");
  t.after(() => clearPhoneHostSettings(process.env));
  const saved = JSON.stringify({ lan: true, origin: "https://desk.example", port: 39141 });
  await writeFile(join(main.dataDir, "host.json"), saved);
  for (const [origin, port] of [
    [undefined, undefined],
    ["", undefined],
    [undefined, ""],
    ["  ", " "],
  ] as const) {
    clearPhoneHostSettings(process.env);
    if (origin !== undefined) process.env.TUKI_REMOTE_ORIGIN = origin;
    if (port !== undefined) process.env.TUKI_REMOTE_PORT = port;
    const server = await main.startServer(origin === undefined ? "launch" : "restart");
    assert.ok(server?.stop);
    t.after(server.stop);
    assert.equal(server.warning(), undefined);
    assert.equal(
      JSON.parse(readFileSync(join(main.dataDir, "running.json"), "utf8")).remotePort ?? null,
      null,
    );
    await server.stop();
  }
  assert.equal(readFileSync(join(main.dataDir, "host.json"), "utf8"), saved);
});

for (const [problem, origin, port, reason] of [
  ["bad origin", "https://desk.example/", "busy", "invalidOrigin"],
  ["http", "http://desk.example", "busy", "invalidOrigin"],
  ["spaces", " https://desk.example ", "busy", "invalidOrigin"],
  ["missing origin", undefined, "busy", "invalidOrigin"],
  ["missing port", "https://desk.example", undefined, "invalidPort"],
  ["blank port", "https://desk.example", " ", "invalidPort"],
  ["busy port", "https://desk.example", "busy", "portBusy"],
  ["auto", "https://desk.example", "auto", "invalidPort"],
] as const)
  test("phone settings leave desktop available: " + problem, async (t) => {
    const main = await desktop("phones-" + problem);
    const folder = main.runtime.web;
    await mkdir(join(folder, "dist"), { recursive: true });
    const page = join(folder, "dist/index.html");
    await copyFile(resolve(import.meta.dirname, "../../web/host.ts"), join(folder, "host.ts"));
    await writeFile(page, "Example");
    const busy = createServer();
    busy.listen(0, "127.0.0.1");
    await once(busy, "listening");
    const address = busy.address();
    assert.ok(address && typeof address !== "string");
    if (origin !== undefined) process.env.TUKI_REMOTE_ORIGIN = origin;
    if (port !== undefined)
      process.env.TUKI_REMOTE_PORT = port === "busy" ? String(address.port) : port;
    t.after(async () => {
      busy.close();
      clearPhoneHostSettings(process.env);
      await rm(page);
    });
    const server = await main.startServer();
    assert.ok(server?.stop);
    t.after(server.stop);
    assert.ok((await server.endpoint()).browserOrigin);
    const warning = server.warning();
    assert.ok(warning && warning.kind === "phone");
    assert.equal(warning.reason, reason);
    assert.doesNotMatch(warning.message, /TUKI_|desk\.example/);
    assert.match(
      warning.message,
      reason === "portBusy"
        ? new RegExp(String(address.port))
        : reason === "invalidPort"
          ? /port/i
          : /HTTPS address/,
    );
    if (problem === "bad origin") {
      const descriptor = join(main.dataDir, "web.json");
      const pid = JSON.parse(readFileSync(descriptor, "utf8")).pid;
      process.kill(pid, "SIGKILL");
      await t.waitFor(
        () => {
          assert.notEqual(JSON.parse(readFileSync(descriptor, "utf8")).pid, pid);
          assert.deepEqual(server.warning(), warning);
        },
        { timeout: 10000 },
      );
    }
  });

test("the launcher receives measured progress while reading saved conversations", async (t) => {
  const main = await desktop("progress");
  const host = await connect(t, main);
  const workspace = host.view.threads[host.view.selected]!.workspace;
  await host.close();
  const updates: number[] = [];
  const sample = setTimeout(() => {}, 1000);
  clearTimeout(sample);
  const refresh = t.mock.method(Object.getPrototypeOf(sample), "refresh");
  const server = await launchServer(main.runtime, main.dataDir, undefined, "desktop", {
    workspace,
    userDataDir: main.dataDir,
    onProgress: (completed) => updates.push(completed),
  });
  assert.ok(server);
  t.after(server.stop);
  assert.ok(updates.some((n) => n > 0));
  assert.ok(refresh.mock.callCount() >= updates.length, "progress extends the startup deadline");
});

test("profile and workspace overrides are honored while missing runtime files fail closed", async (t) => {
  process.env.TUKI_DATA_DIR = join(root, "alternate profile");
  process.env.TUKI_WORKSPACE = join(root, "alternate project");
  await mkdir(process.env.TUKI_WORKSPACE);
  const chosen = await desktop("explicit profile");
  assert.equal(chosen.dataDir, profile);
  const isolated = await connect(t, chosen);
  assert.equal(existsSync(join(profile, "tuki.sqlite3")), true);
  assert.equal(existsSync(process.env.TUKI_DATA_DIR), false);
  await isolated.close();
  const main = await desktop(undefined);
  assert.equal(main.dataDir, process.env.TUKI_DATA_DIR);
  const host = await connect(t, main);
  assert.equal((await host.request({ type: "projects" })).root, process.env.TUKI_WORKSPACE);
  await host.close();
  assert.equal(main.runtime.node, join(process.resourcesPath, bundledNode));
  await rm(join(process.resourcesPath, bundledNode));
  await assert.rejects(main.startServer(), /incomplete/);
  assert.equal(existsSync(join(main.dataDir, "running.json")), false);
  const dev = sourceRuntime(root);
  assert.equal(dev.server, process.env.TUKI_SERVER_BIN);
  assert.equal(dev.claude, process.env.TUKI_CLAUDE_ADAPTER);
  assert.equal(dev.codex, process.env.TUKI_CODEX_ADAPTER);
});

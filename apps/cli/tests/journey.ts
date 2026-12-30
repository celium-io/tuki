import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import {
  writeFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { serverEnvironment } from "@tuki/testing/server-environment";
import { checkWebHost } from "@tuki/testing/web-host";
import type { RpcClient, View } from "@tuki/testing/workspace-rpc";

// Node accepts headers on a WebSocket handshake, unlike the DOM constructor.
const BrowserSocket = WebSocket as typeof WebSocket &
  (new (url: string, options: { headers: Record<string, string> }) => WebSocket);

async function pairedPrompt(
  socket: WebSocket,
  { id, expires }: { id: string; expires: number },
  root: string,
  receipt: string,
  revoke: () => void,
) {
  const signal = AbortSignal.timeout(20000);
  const views: View[] = [];
  const replies = new Map<number, { error?: string }>();
  // Keep observing patches while a command is pending. An answer and an
  // acknowledgement can arrive in either order, even in the same read.
  socket.onmessage = ({ data }) => {
    const frame = JSON.parse(data);
    if (frame.view) views.push(frame.view);
    if (frame.id !== undefined) replies.set(frame.id, frame);
  };
  async function waitFor(check: () => boolean) {
    while (!check()) {
      assert.equal(socket.readyState, WebSocket.OPEN);
      await once(socket, "message", { signal });
    }
  }
  let sequence = 0;
  async function send(command: Parameters<RpcClient["request"]>[0]) {
    const id = ++sequence;
    socket.send(JSON.stringify({ id, command }));
    await waitFor(() => replies.has(id));
    const reply = replies.get(id)!;
    if (typeof reply.error === "string") throw new Error(reply.error);
  }
  try {
    await once(socket, "open", { signal });
    socket.send(JSON.stringify({ version: 1, cookie: true }));
    await waitFor(() => views.length > 0);
    assert.deepEqual(views[0]!.remoteAccess, {
      id,
      expires,
      workspace: true,
      terminal: false,
    });
    await assert.rejects(send({ type: "phones", action: "list" }), /unavailable/);
    const provider = "registry-sample";
    const text = "checkpoint";
    const { selected: threadId, threads } = views[0]!;
    assert.deepEqual(Object.keys(threads!), [threadId]);
    assert.equal(threads![threadId]!.workspace, root);
    assert.equal(threads![threadId]!.provider, provider);
    async function prompt(threadId: string, count: number) {
      await send({
        type: "thread",
        threadId,
        action: {
          type: "setDraft",
          draft: text,
          draftRevision: views.findLast((view) => view.threads?.[threadId])?.threads?.[threadId]
            ?.draftRevision,
        },
      });
      const start = views.length;
      await send({
        type: "thread",
        threadId,
        action: { type: "submit", text, expectedProvider: provider },
      });
      const answers = () => {
        const rows = new Map(
          views
            .slice(start)
            .filter((view) => view.selected === threadId)
            .flatMap((view) => view.entries?.changed ?? []),
        );
        return [...rows.values()].filter((row) => row.type === "agent").map((row) => row.text);
      };
      await waitFor(() => answers().length >= 2);
      assert.deepEqual(answers(), ["Saved answer", "Later answer"]);
      const requests = readFileSync(receipt, "utf8").trim().split("\n");
      assert.equal(requests.length, count);
      const request = JSON.parse(requests[count - 1]!);
      assert.equal(request.sessionId, "root");
      assert.deepEqual(request.prompt, [{ type: "text", text }]);
    }
    await prompt(threadId, 1);
    const before = views.length;
    await send({ type: "newThread", root, provider: null, draft: "", parentId: null });
    const next = () =>
      views
        .slice(before)
        .find((view) => view.selected !== threadId && view.threads?.[view.selected]);
    await waitFor(() => !!next());
    const second = next()!;
    assert.equal(second.threads![second.selected]!.workspace, root);
    assert.equal(second.threads![second.selected]!.provider, provider);
    await prompt(second.selected, 2);
    const disconnected = once(socket, "close", { signal });
    revoke();
    assert.equal((await disconnected)[0].code, 4401);
  } finally {
    socket.close();
  }
}

export const exe = process.platform === "win32" ? "tuki.exe" : "tuki";
export async function exercise(program: string, temporaryRoot = tmpdir()) {
  // The device database refuses symlinks in the profile path on restart.
  using dir = mkdtempDisposableSync(join(realpathSync.native(temporaryRoot), "tuki-cli-"));
  const profile = join(dir.path, "profile");
  const workspace = join(dir.path, "workspace");
  const project = join(dir.path, "project");
  mkdirSync(workspace);
  mkdirSync(project);
  const env = serverEnvironment({
    TUKI_DATA_DIR: profile,
    TUKI_WORKSPACE: workspace,
    TUKI_CODEX_ADAPTER: undefined,
    TUKI_CLAUDE_ADAPTER: undefined,
  });
  const invoke = (...args: string[]) =>
    spawnSync(program, ["--json", ...args], {
      env,
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
    });
  const human = (...args: string[]) => {
    const result = spawnSync(program, args, { env, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /^\s*[[{]/);
    return result.stdout;
  };
  assert.match(human("--help"), /hosts +.*preview/i);
  assert.match(human("doctor"), /Server +No active profile\. Run tuki serve first\.\s*$/m);
  assert.equal(
    JSON.parse(invoke("status").stderr).error,
    "No active profile. Run tuki serve first.",
  );
  const run = (...args: string[]) => {
    const call = invoke(...args);
    assert.equal(call.status, 0, call.stderr);
    return JSON.parse(call.stdout);
  };
  function assertLinkedHostsOff() {
    const call = invoke("hosts", "list");
    assert.equal(call.status, 1);
    assert.equal(
      JSON.parse(call.stderr).error,
      "Linked hosts are off. Start both servers with TUKI_LINKED_HOSTS=1.",
    );
  }
  function unchanged(group: "hosts" | "devices", id: string) {
    const plain = spawnSync(program, [group, "revoke", id], {
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(plain.status, 1);
    assert.equal(plain.stdout, "");
    assert.ok(plain.stderr.includes("tuki " + group + " list"));
    const call = invoke(group, "revoke", id);
    assert.equal(call.status, 1, "A missing grant must not report success");
    assert.equal(call.stdout, "");
    assert.match(JSON.parse(call.stderr).error, new RegExp("Nothing revoked.*" + group + " list"));
  }
  assert.notEqual(invoke("status").status, 0);
  assert.equal(run("doctor").web, true);
  assert.match(human("service", "status"), /^Service .*not installed/);
  assert.equal(run("service", "status").installed, false);
  if (process.platform === "linux") {
    assert.match(
      human("doctor"),
      /Browser +(?:Missing lib|Required browser libraries found|Could not check browser libraries)/,
    );
    assert.equal(typeof run("doctor").browserLibraries, "string");
  }
  assert.notEqual(invoke("serve", "--lan", "--origin", "http://host.example").status, 0);
  assert.notEqual(invoke("pair", "--terminal").status, 0);
  const receipt = join(dir.path, "receipt");
  const adapter = resolve(import.meta.dirname, "../../server/tests/prompt.ts");
  const setup = (
    profile: string,
    folder: string,
    install: boolean,
    id = "registry-sample",
    valid = true,
  ) => {
    const answers = [
      folder,
      ...(install ? [id, process.execPath, "y", JSON.stringify([adapter, receipt])] : [""]),
      "local",
      "n",
      "",
    ];
    const call = spawnSync(program, ["--data-dir", profile, "--json", "setup", "--stdin"], {
      env,
      encoding: "utf8",
      timeout: 20000,
      windowsHide: true,
      input: answers.join("\n"),
    });
    if (!valid) {
      assert.notEqual(call.status, 0);
      assert.match(call.stderr, /existing project folder/);
      return;
    }
    assert.equal(call.status, 0, call.stderr);
    assert.equal(JSON.parse(call.stdout).configured, true);
    assert.equal(existsSync(join(profile, "running.json")), false);
  };
  setup(profile, join(dir.path, "missing"), true, "registry-invalid", false);
  setup(profile, "", true, "registry-alpine");
  setup(profile, project, true);
  // Setup uses the maintenance server, which does not restore conversations.
  {
    using db = new DatabaseSync(join(profile, "tuki.sqlite3"));
    db.prepare("INSERT OR REPLACE INTO preferences VALUES(1,?)").run(
      JSON.stringify({ removedProjects: [realpathSync.native(project)] }),
    );
  }
  setup(profile, project, true);
  {
    using db = new DatabaseSync(join(profile, "tuki.sqlite3"), { readOnly: true });
    const prefs = db.prepare("SELECT data FROM preferences WHERE id=1").get();
    assert.deepEqual(JSON.parse(String(prefs?.data)).removedProjects, []);
  }
  const origin = "https://host.example";
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  listener.close();
  await once(listener, "close");
  const args = [
    "serve",
    "--lan",
    "--origin",
    origin,
    "--port",
    String(port),
    "--exit-on-stdin-eof",
  ];
  const start = async (args: string[], check: () => Promise<void>) => {
    const child = spawn(program, ["--json", ...args], {
      env,
      windowsHide: true,
    });
    let errors = "";
    child.stderr.on("data", (chunk) => (errors += chunk));
    const exit = once(child, "exit");
    try {
      const first = await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next();
      assert.equal(first.done, false, errors);
      const ready = JSON.parse(first.value);
      assert.equal(ready.browser, true);
      assert.doesNotMatch(first.value, /token|#pair|#[a-z0-9]{40}/i);
      assert.deepEqual(run("status"), ready);
      assert.notEqual(invoke("serve", "--local").status, 0);
      assert.equal(run("status").pid, ready.pid);
      await check();
    } finally {
      child.stdin.end();
      const [code] = await exit;
      assert.equal(code, 0, errors);
      assert.equal(existsSync(join(env.TUKI_DATA_DIR!, "running.json")), false);
      assert.equal(existsSync(join(env.TUKI_DATA_DIR!, "web.json")), false);
    }
  };
  let lost = "";
  let oldCookie = "";
  await start(args, async () => {
    const descriptor = join(profile, "web.json");
    const active = readFileSync(descriptor, "utf8");
    await checkWebHost(descriptor, async () => {
      const { stdout } = await promisify(execFile)(program, ["--json", "status"], {
        env,
        windowsHide: true,
        timeout: 15000,
      });
      const status = JSON.parse(stdout);
      if (!status.browser) {
        assert.equal(status.origin, null);
        assert.match(status.warning, /offline/);
      }
      return status.browser;
    });
    for (const patch of [{ phoneUnavailable: true }, { pid: 0 }]) {
      writeFileSync(descriptor, JSON.stringify({ ...JSON.parse(active), ...patch }));
      try {
        const status = run("status");
        assert.equal(status.origin, null);
        assert.match(status.warning, /offline/);
        assert.notEqual(invoke("pair").status, 0);
      } finally {
        writeFileSync(descriptor, active);
      }
    }
    assert.equal(run("status").origin, origin);
    const remote = "http://127.0.0.1:" + port;
    assertLinkedHostsOff();
    assert.equal((await fetch(remote + "/admin", { method: "POST" })).status, 404);
    const info = JSON.parse(readFileSync(join(profile, "running.json"), "utf8"));
    const admin = "http://127.0.0.1:" + info.port + "/admin";
    const post = (token: string, body: object, headers: Record<string, string> = {}) =>
      fetch(admin, {
        method: "POST",
        headers: { authorization: "Bearer " + token, ...headers },
        body: JSON.stringify(body),
      });
    assert.equal((await post(info.clientToken, { type: "agents" })).status, 401);
    assert.equal((await post(info.token, { type: "agents" }, { origin })).status, 401);
    assert.equal((await post(info.token, { type: "resetPreferences" })).status, 403);
    for (const folder of [dir.path, profile]) {
      assert.match(invoke("projects", "add", folder).stderr, /separate folders/);
    }
    assert.match(invoke("agents", "install", "invalid", "bad", "--yes").stderr, /registry-/);
    assert.equal(run("projects", "add", project).added, realpathSync.native(project));
    assert.ok(run("projects", "list").projects.includes(realpathSync.native(project)));
    const agents = run("agents", "list");
    const sample = (items: { id: string; enabled: boolean; revision: string }[]) =>
      items.find((item) => item.id === "registry-sample")!;
    assert.deepEqual(agents.map((item: { id: string }) => item.id).sort(), [
      "registry-alpine",
      "registry-sample",
    ]);
    assert.notEqual(invoke("agents", "add", "registry-sample", process.execPath).status, 0);
    assert.equal(sample(run("agents", "list")).revision, sample(agents).revision);
    assert.equal(sample(run("agents", "disable", "registry-sample")).enabled, false);
    assert.equal(sample(run("agents", "enable", "registry-sample")).enabled, true);
    let link = run("pair", "--workspace").url;
    assert.ok(link.startsWith(origin + "/#pair="));
    const redeem = () =>
      fetch(remote + "/pair", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({
          name: "Laptop",
          pair: link.split("=")[1],
          version: 1,
        }),
      });
    const lifetime = 30 * 86400000;
    const earliestExpiry = Date.now() + lifetime;
    const paired = await redeem();
    const latestExpiry = Date.now() + lifetime;
    assert.equal(paired.status, 204);
    const cookie = paired.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    assert.equal((await redeem()).status, 401);
    const [device] = run("devices", "list").devices;
    assert.equal(device.name, "Laptop");
    assert.ok(device.expires >= earliestExpiry && device.expires <= latestExpiry);
    const listing = human("devices", "list");
    const expiry = listing.match(/Browser access expires (\S+)/);
    assert.ok(expiry);
    assert.equal(Date.parse(expiry[1]!), device.expires);
    assert.ok(
      listing.includes(device.id) && listing.includes("Laptop") && listing.includes("Workspace"),
    );
    assert.ok(human("projects", "list").includes(realpathSync.native(project)));
    assert.ok(human("agents", "list").includes("registry-sample"));
    assert.equal(device.workspace, true);
    assert.equal(device.terminal, false);
    const socket = new BrowserSocket("ws://127.0.0.1:" + port + "/client", {
      headers: { origin, cookie },
    });
    await pairedPrompt(socket, device, realpathSync.native(project), receipt, () => {
      assert.deepEqual(run("devices", "revoke", device.id).devices, []);
    });
    link = run("pair").url;
    const other = await redeem();
    assert.equal(other.status, 204);
    oldCookie = other.headers.get("set-cookie")!.split(";")[0]!;
    lost = run("devices", "list").devices[0].id;
    unchanged("devices", "missing");
  });
  await start(["serve", "--local", "--exit-on-stdin-eof"], async () => {
    assert.equal(run("status").origin, null);
    assert.equal(run("devices", "list").devices[0].id, lost);
    assert.deepEqual(run("devices", "revoke", lost).devices, []);
    unchanged("devices", lost);
    assert.notEqual(invoke("pair").status, 0);
  });
  await start(args, async () => {
    assert.deepEqual(run("devices", "list").devices, []);
    const rejected = new BrowserSocket("ws://127.0.0.1:" + port + "/client", {
      headers: { origin, cookie: oldCookie },
    });
    await once(rejected, "open", { signal: AbortSignal.timeout(5000) });
    rejected.send(JSON.stringify({ version: 1, cookie: true }));
    assert.equal(
      (await once(rejected, "close", { signal: AbortSignal.timeout(5000) }))[0].code,
      4401,
    );
    const remaining = run("agents", "remove", "registry-alpine");
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, "registry-sample");
    assert.equal(remaining[0].enabled, true);
    assert.deepEqual(run("agents", "remove", "registry-sample"), []);
  });
  // A profile with a due task and an interrupted conversation must stay idle during setup.
  {
    using db = new DatabaseSync(join(profile, "tuki.sqlite3"));
    db.exec(
      "UPDATE threads SET data=json_set(data,'$.running',json('true'),'$.resumeId','pending')",
    );
    const spec = {
      name: "Pending",
      root: project,
      provider: "registry-sample",
      prompt: "pending",
      timing: { type: "interval", minutes: 30 },
    };
    const task = {
      id: "pending",
      revision: "revision",
      spec,
      enabled: true,
      nextRunAt: 1,
      lastRunAt: null,
      lastThreadId: null,
    };
    db.prepare("INSERT INTO schedules VALUES(?,?)").run(task.id, JSON.stringify(task));
    db.prepare("INSERT OR REPLACE INTO preferences VALUES(1,?)").run(
      JSON.stringify({ autoResume: true, labScheduledTasks: true }),
    );
  }
  setup(profile, project, false);
  {
    using db = new DatabaseSync(join(profile, "tuki.sqlite3"), { readOnly: true });
    assert.deepEqual(
      db
        .prepare("SELECT data FROM threads")
        .all()
        .map((r) => JSON.parse(String(r.data)).running),
      [true, true],
    );
    assert.equal(
      JSON.parse(String(db.prepare("SELECT data FROM schedules").get()!.data)).nextRunAt,
      1,
    );
  }
  const empty = join(dir.path, "without-project");
  setup(empty, "", true);
  env.TUKI_DATA_DIR = empty;
  delete env.TUKI_WORKSPACE;
  await start(["serve", "--local", "--exit-on-stdin-eof"], async () => {
    assert.deepEqual(run("projects", "list"), { root: null, projects: [] });
    assert.equal(human("projects", "list").trim(), "Projects (0)");
    using db = new DatabaseSync(join(empty, "tuki.sqlite3"), { readOnly: true });
    assert.deepEqual(
      db
        .prepare("SELECT data FROM threads")
        .all()
        .map((r) => JSON.parse(String(r.data)).provider),
      ["registry-sample"],
    );
    assert.equal(
      human("projects", "add", project).trim(),
      "Added project " + realpathSync.native(project),
    );
    assert.deepEqual(run("projects", "list"), {
      root: null,
      projects: [realpathSync.native(project)],
    });
  });
  env.TUKI_WORKSPACE = workspace;
  env.TUKI_LINKED_HOSTS = "1";
  await start(["serve", "--local", "--exit-on-stdin-eof"], async () => {
    assertLinkedHostsOff();
  });
  await start(args, async () => {
    const initial = run("hosts", "invite");
    assert.match(initial.access, /^View only .*project paths and thread titles/);
    const first = initial.invitation as string;
    assert.ok(first.startsWith(origin + "/#host-link="));
    const redirected = spawnSync(program, ["hosts", "invite"], {
      env,
      windowsHide: true,
      encoding: "utf8",
    });
    assert.equal(redirected.status, 1);
    assert.match(redirected.stderr, /invitations are private/);
    assert.ok(!redirected.stdout);
    const viewer = join(dir.path, "viewer");
    env.TUKI_DATA_DIR = viewer;
    try {
      await start(["serve", "--exit-on-stdin-eof"], async () => {
        unchanged("devices", "missing");
        const link = (url: string) =>
          spawnSync(program, ["--json", "hosts", "link", "--stdin"], {
            env,
            encoding: "utf8",
            input: url.replace(origin, "http://127.0.0.1:" + port) + "\n",
            timeout: 15000,
            windowsHide: true,
          });
        const source = (...args: string[]) => run("--data-dir", empty, "hosts", ...args);
        assert.equal(run("hosts", "rename", "Desk").name, "Desk");
        assert.match(human("hosts", "rename", "Desk"), /This computer +Desk/);
        const accepted = link(first);
        assert.equal(accepted.status, 0, accepted.stderr);
        assert.ok(!/secret|#host-link=/.test(accepted.stdout));
        const [saved] = run("hosts", "list").links;
        assert.equal(saved.name, "host");
        assert.equal(saved.control, false);
        const readable = human("hosts", "list");
        assert.ok(readable.includes(saved.id) && readable.includes(saved.revision));
        assert.match(readable, /View only/);
        // Hold the first connection before its hello. No other link change
        // should wait behind it and exhaust the CLI's administration deadline.
        await using slow = createServer();
        slow.listen(0, "127.0.0.1");
        await once(slow, "listening");
        const address = slow.address();
        assert.ok(address && typeof address === "object");
        const second = source("invite").invitation as string;
        const connecting = once(slow, "connection", { signal: AbortSignal.timeout(5000) });
        const blocked = spawn(program, ["--json", "hosts", "link", "--stdin"], {
          env,
          windowsHide: true,
          timeout: 15000,
        });
        const exit = once(blocked, "exit");
        blocked.stdin.end(`http://127.0.0.1:${address.port}/#host-link=studio.sample\n`);
        const [socket] = await connecting;
        try {
          const overlapping = invoke("hosts", "unlink", saved.id, saved.revision);
          assert.equal(overlapping.status, 1);
          assert.match(overlapping.stderr, /Another link change is in progress/);
          const competing = link(second);
          assert.equal(competing.status, 1);
          assert.match(competing.stderr, /Another link change is in progress/);
          assert.equal(run("hosts", "list").links[0].revision, saved.revision);
        } finally {
          socket.destroy();
          await exit;
        }
        const [grant] = source("list").grants;
        assert.equal(grant.name, "Desk");
        unchanged("hosts", "missing");
        assert.deepEqual(source("revoke", grant.id).grants, []);
        assert.equal(invoke("--data-dir", empty, "hosts", "revoke", grant.id).status, 1);
        const stale = invoke("hosts", "unlink", saved.id, "old");
        assert.equal(stale.status, 1);
        assert.match(stale.stderr, /This link changed/);
        assert.deepEqual(
          run("hosts", "list").links.map((link: { id: string }) => link.id),
          [saved.id],
        );
        assert.deepEqual(run("hosts", "unlink", saved.id, saved.revision).links, []);
        const replay = link(first);
        assert.equal(replay.status, 1);
        assert.ok(!(replay.stdout + replay.stderr).includes(new URL(first).hash.split(".")[1]!));
        assert.match(replay.stderr, /used, expired or replaced/);
        assert.deepEqual(run("hosts", "list").links, []);
        const retried = link(second);
        assert.equal(retried.status, 0, retried.stderr);
        const [replacement] = run("hosts", "list").links;
        assert.equal(replacement.id, saved.id);
        assert.notEqual(replacement.revision, saved.revision);
        assert.deepEqual(run("hosts", "unlink", replacement.id, replacement.revision).links, []);
        const issued = source("invite", "--control");
        assert.match(issued.access, /^Control .*approve actions.*edit files.*commit/);
        const control = link(issued.invitation);
        assert.equal(control.status, 0, control.stderr);
        const [active] = run("hosts", "list").links;
        assert.equal(active.control, true);
        assert.equal(source("list").grants[0].control, true);
        assert.deepEqual(run("hosts", "unlink", active.id, active.revision).links, []);
        assert.deepEqual(source("list").grants, []);
      });
    } finally {
      env.TUKI_DATA_DIR = empty;
    }
  });
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ProjectActions, RepositoryAction, RepositoryInfo } from "@tuki/protocol";
import { connect, primary, profileDir, restartAfter, useServer } from "@tuki/testing/workspace-rpc";

useServer();

// Git still negotiates with a real upload-pack. Only the SSH transport is scripted.
async function remote(t: TestContext, tracked = false) {
  const home = join(profileDir(), crypto.randomUUID());
  const root = join(home, "checkout");
  const source = join(home, "source");
  mkdirSync(home);
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: home,
      windowsHide: true,
      encoding: "utf8",
    }).trim();
  git("init", "-q", "--template=", "-b", "main", source);
  const commit = (message: string) =>
    git(
      "-C",
      source,
      "-c",
      "user.name=River",
      "-c",
      "user.email=river@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--no-gpg-sign",
      "--allow-empty",
      "-qm",
      message,
    );
  writeFileSync(
    join(source, "tuki.json"),
    JSON.stringify({
      actions: [
        { id: "check", label: "Check", command: "echo checked", hook: null, preview: null },
      ],
    }),
  );
  git("-C", source, "add", "tuki.json");
  commit("Initial");
  git("clone", "-q", "--template=", source, root);
  const url = "git@example.invalid:trails.git";
  git("-C", root, "remote", "set-url", "origin", url);
  commit("Incoming");
  const incoming = git("-C", source, "rev-parse", "HEAD");
  const checkout = (ref: string) => git("-C", root, "rev-parse", ref);
  const original = checkout("HEAD");

  let transport: Socket | undefined;
  const server = createServer((s) => {
    // Killing the transport on Windows can reset the connection instead of sending EOF.
    s.on("error", (error: NodeJS.ErrnoException) => assert.equal(error.code, "ECONNRESET"));
    transport = s;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    transport?.destroy();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  writeFileSync(
    join(home, "wait.cjs"),
    [
      "process.exitCode = 1;",
      `require("node:net").connect(${address.port}, "127.0.0.1")`,
      "  .setTimeout(20000, () => process.exit(1))",
      '  .on("data", () => { process.exitCode = 0; });',
    ].join("\n"),
  );
  writeFileSync(
    join(home, ".gitconfig"),
    String.raw`[core]
    sshCommand = "node \"$HOME/wait.cjs\" && exec git upload-pack \"$HOME/source\" #"
[ssh]
    variant = simple
`,
  );
  await restartAfter(0, {
    contextHome: home,
    workspace: tracked ? source : root,
    dataDir: join(home, "profile"),
  });
  const threadId = primary.views[0].selected;
  if (tracked) await primary.request({ type: "addRoot", root });
  const viewer = await connect(threadId);
  const scope = { threadId, root: source };
  const track = { type: "trackRepository", ...scope, path: root } as const;
  const target = tracked ? { threadId, id: (await viewer.request(track))[0]!.id } : undefined;
  const send = (action: RepositoryAction) =>
    viewer.request({ type: "repository", root, action, target });
  const inspect = () => send({ type: "inspect" }) as Promise<RepositoryInfo>;
  async function hold(action: RepositoryAction) {
    const result = send(action).catch((error: Error) => error);
    await t.waitFor(() => assert.ok(transport), { timeout: 10000 });
    assert.ok(transport);
    const socket = transport;
    const started = performance.now();
    const ping = viewer.request({ type: "ping" });
    await Promise.race([
      ping,
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error("ping blocked behind Git")), 3000).unref();
      }),
    ]);
    t.diagnostic(`Ping during Git took ${Math.ceil(performance.now() - started)} ms`);
    assert.ok(!socket.destroyed);
    return { result, socket };
  }
  return {
    root,
    viewer,
    url,
    send,
    inspect,
    hold,
    checkout,
    original,
    incoming,
    git,
    scope,
    target,
  };
}

for (const type of ["fetch", "pull", "clone"] as const) {
  test(`${type} keeps the socket responsive and returns the Git result`, async (t) => {
    const { root, viewer, url, inspect, hold, checkout, incoming, original, git } = await remote(t);
    const job = crypto.randomUUID();
    const { result, socket } = await hold(
      type === "clone"
        ? { type, url, folder: "copy", job }
        : {
            type: "update",
            snapshot: (await inspect()).snapshot,
            operation: { type, remote: "origin", job },
          },
    );
    const threadId = viewer.views[0].selected;
    const draft = "Edit during " + type;
    await viewer.request({
      type: "thread",
      threadId,
      action: { type: "setDraft", draft },
    });
    await t.waitFor(() =>
      assert.ok(viewer.views.some((v) => v.threads?.[threadId]?.draft === draft)),
    );
    assert.equal((await connect(threadId)).views[0].threads[threadId]?.draft, draft);
    await assert.rejects(inspect(), /Wait for Git/);
    await assert.rejects(primary.request({ type: "cancelGit", job }), /no longer running/);
    assert.ok(!socket.destroyed);
    socket.end("go");
    if (type === "clone") {
      assert.equal(await result, join(root, "copy"));
      assert.equal(git("-C", join(root, "copy"), "rev-parse", "HEAD"), incoming);
    } else {
      assert.equal(await result, null);
      assert.equal(checkout("origin/main"), incoming);
      assert.equal(checkout("HEAD"), type === "pull" ? incoming : original);
    }
  });
}

test("cancel stops the clone transport, preserves files and releases the job", async (t) => {
  const { root, viewer, url, hold, inspect, send } = await remote(t);
  const job = crypto.randomUUID();
  const clone = { type: "clone", url, folder: "partial", job } as const;
  await assert.rejects(send({ ...clone, job: "bad" }), /Invalid Git operation ID/);
  const { result, socket } = await hold(clone);
  const note = join(root, "partial", "notes");
  writeFileSync(note, "keep");
  await assert.rejects(
    viewer.request({ type: "cancelGit", job: crypto.randomUUID() }),
    /no longer running/,
  );
  await viewer.request({ type: "cancelGit", job });
  assert.match(String(await result), /cancelled.*folder/i);
  await t.waitFor(() => assert.ok(socket.destroyed));
  assert.equal(readFileSync(note, "utf8"), "keep");
  assert.ok((await inspect()).dirty);
});

test("disconnect stops fetch and a stale retry leaves refs unchanged", async (t) => {
  const { viewer, inspect, hold, checkout, original, root } = await remote(t);
  const action = {
    type: "update",
    snapshot: (await inspect()).snapshot,
    operation: { type: "fetch", remote: "origin", job: crypto.randomUUID() },
  } as const;
  const { socket, result } = await hold(action);
  await viewer.close();
  assert.match(String(await result), /Viewer closed/);
  await t.waitFor(() => assert.ok(socket.destroyed));
  assert.equal(checkout("origin/main"), original);
  await assert.rejects(
    primary.request({
      type: "repository",
      root,
      action: { ...action, snapshot: "stale" },
    }),
    /repository changed/,
  );
});

test("a failed fetch from a client without job IDs still allows ping and releases the job", async (t) => {
  const { inspect, hold, checkout, original } = await remote(t);
  const { socket, result } = await hold({
    type: "update",
    snapshot: (await inspect()).snapshot,
    operation: { type: "fetch", remote: "origin" },
  });
  socket.end();
  assert.match(String(await result), /Fetch failed/);
  assert.equal(checkout("origin/main"), original);
  assert.equal((await inspect()).head, original);
});

for (const type of ["fetch", "pull"] as const) {
  test(`cancel during ${type} stops the transport and releases the checkout lock`, async (t) => {
    const { viewer, inspect, hold, checkout, original, send, root } = await remote(t);
    const actions = (): Promise<ProjectActions> =>
      viewer.request({
        type: "projectActions",
        threadId: viewer.views[0].selected,
        root,
        operation: { type: "inspect" },
      });
    const { revision } = (await viewer.request({
      type: "projectActions",
      threadId: viewer.views[0].selected,
      root,
      operation: {
        type: "trust",
        id: "check",
        trusted: true,
        revision: (await actions()).revision,
      },
    })) as ProjectActions;
    const job = crypto.randomUUID();
    const { snapshot } = await inspect();
    const { socket, result } = await hold({
      type: "update",
      snapshot,
      operation: { type, remote: "origin", job },
    });
    await assert.rejects(actions(), /Wait for Git/);
    await viewer.request({ type: "cancelGit", job });
    assert.match(String(await result), /cancelled.*checkout/i);
    await t.waitFor(() => assert.ok(socket.destroyed));
    assert.equal(checkout("origin/main"), original);
    const reviewed = await actions();
    assert.equal(reviewed.revision, revision, "lock contention must preserve action reviews");
    assert.deepEqual(reviewed.trusted, ["check"]);
    const file = join(root, "tuki.json");
    writeFileSync(file, readFileSync(file, "utf8").replace("echo checked", "echo changed"));
    const changed = await actions();
    assert.notEqual(changed.revision, revision);
    assert.deepEqual(changed.trusted, []);
    await send({
      type: "update",
      snapshot: (await inspect()).snapshot,
      operation: { type: "createBranch", name: "retry", from: "HEAD" },
    });
    assert.equal((await inspect()).branch, "retry");
  });
}

test("pull reports a completed fetch and refuses to merge after a checkout edit", async (t) => {
  const { root, inspect, hold, checkout, incoming, original } = await remote(t);
  const { socket, result } = await hold({
    type: "update",
    snapshot: (await inspect()).snapshot,
    operation: { type: "pull", remote: "origin", job: crypto.randomUUID() },
  });
  writeFileSync(join(root, "notes"), "keep");
  socket.end("go");
  assert.match(String(await result), /fetched.*checkout changed/i);
  assert.equal(checkout("origin/main"), incoming);
  assert.equal(checkout("HEAD"), original);
  assert.equal(readFileSync(join(root, "notes"), "utf8"), "keep");
});

test("untracking during pull leaves fetched refs but does not move the checkout", async (t) => {
  const { viewer, scope, target, inspect, hold, checkout, incoming, original } = await remote(
    t,
    true,
  );
  assert.ok(target);
  const { socket, result } = await hold({
    type: "update",
    snapshot: (await inspect()).snapshot,
    operation: { type: "pull", remote: "origin", job: crypto.randomUUID() },
  });
  await viewer.request({ type: "untrackRepository", ...scope, id: target.id });
  socket.end("go");
  assert.match(String(await result), /fetched.*tracked repository changed/i);
  assert.equal(checkout("origin/main"), incoming);
  assert.equal(checkout("HEAD"), original);
});

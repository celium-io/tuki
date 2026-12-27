import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { launchServer, packagedRuntime, sourceRuntime } from "./launcher.ts";

function launch(t: TestContext, profile: NodeJS.ProcessEnv = {}, dataDir = "profile") {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.property(process, "env", {
    ...process.env,
    TUKI_WORKSPACE: undefined,
    TUKI_DATA_DIR: undefined,
    ...profile,
    TUKI_CLAUDE_ADAPTER: "peer.ts",
    TUKI_CODEX_ADAPTER: "peer.ts",
  });
  const child = Object.assign(new EventEmitter(), {
    pid: 4321,
    stdin: { end: t.mock.fn() },
    stdout: new PassThrough(),
    kill: t.mock.fn(),
  });
  let env!: NodeJS.ProcessEnv;
  const spawn = t.mock.method(
    childProcess,
    "spawn",
    (_exe: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      env = options.env;
      return child;
    },
  );
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  // This mock models only the API child, even when the checkout has a built web app.
  const started = launchServer(sourceRuntime(import.meta.dirname), dataDir, undefined, "headless");
  return { child, started, env };
}

test("packaged installs resolve the bundled server and Node for each platform", () => {
  const resources = join("Example", "resources");
  for (const [platform, exe] of [
    ["win32", ".exe"],
    ["darwin", ""],
    ["linux", ""],
  ] as const) {
    const runtime = packagedRuntime(resources, platform);
    assert.equal(runtime.server, join(resources, "server", "tuki-server" + exe), platform);
    assert.equal(runtime.node, join(resources, "runtime", "node" + exe), platform);
    assert.equal(runtime.npm, join(resources, "runtime/node_modules/npm/bin/npm-cli.js"));
  }
  assert.deepEqual(packagedRuntime(resources), packagedRuntime(resources, process.platform));
});

test("normal launches use No Project and a per-user project home", async (t) => {
  const { child, started, env } = launch(t);
  assert.equal(env.TUKI_WORKSPACE, undefined);
  assert.equal(env.TUKI_MANAGED_HOME, join(homedir(), ".tuki"));
  child.stdout.write(JSON.stringify({ event: "listening", port: 1234 }) + "\n");
  await started;
  child.emit("exit", 0);
});

test("custom profiles keep managed files isolated and respect explicit working folders", async (t) => {
  const { child, started, env } = launch(t, {
    TUKI_DATA_DIR: "profile",
    TUKI_WORKSPACE: "orchard",
  });
  assert.equal(env.TUKI_DATA_DIR, "profile");
  assert.equal(env.TUKI_MANAGED_HOME, undefined);
  assert.equal(env.TUKI_WORKSPACE, resolve("orchard"));
  child.stdout.write(JSON.stringify({ event: "listening", port: 1234 }) + "\n");
  await started;
  child.emit("exit", 0);
});

test("repeated stop waits for one graceful exit and cancels the fallback", async (t) => {
  const { child, started } = launch(t);
  child.stdout.write(JSON.stringify({ event: "listening", port: 1234 }) + "\n");
  const server = await started;
  assert.ok(server);
  const stopped = server.stop();
  assert.equal(server.stop(), stopped);
  assert.equal(child.stdin.end.mock.callCount(), 1);
  t.mock.timers.tick(7_000);
  assert.equal(child.kill.mock.callCount(), 0);
  child.emit("exit", 0);
  await stopped;
  t.mock.timers.tick(2_000);
  assert.equal(child.kill.mock.callCount(), 0);
});

test("after 30 seconds without progress the launcher waits for its stalled child to exit", async (t) => {
  const { child, started } = launch(t);
  let settled = false;
  const failure = assert.rejects(started, /stopped making progress.*Check the drive/).then(() => {
    settled = true;
  });
  t.mock.timers.tick(29_999);
  assert.equal(child.stdin.end.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(child.stdin.end.mock.callCount(), 1);
  t.mock.timers.tick(7_999);
  assert.equal(child.kill.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(child.kill.mock.callCount(), 1);
  await tick();
  assert.equal(settled, false);
  child.emit("exit", 1);
  await failure;
});

for (const owner of ["its own", "another"]) {
  test("stopping a stuck server handles the running.json of " + owner + " server", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "tuki-launcher-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { child, started } = launch(t, {}, dir);
    child.stdout.write(JSON.stringify({ event: "listening", port: 1234 }) + "\n");
    const server = await started;
    assert.ok(server);
    const file = join(dir, "running.json");
    const pid = owner === "its own" ? child.pid : child.pid + 1;
    await writeFile(file, JSON.stringify({ pid, token: "example" }));
    const stopped = server.stop();
    t.mock.timers.tick(8_000);
    assert.equal(child.kill.mock.callCount(), 1);
    child.emit("exit", null);
    await stopped;
    assert.equal(existsSync(file), owner === "another");
  });
}

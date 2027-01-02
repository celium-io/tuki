import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { serverBinary as binary, startWeb } from "@tuki/testing/paths";
import { serverEnvironment } from "@tuki/testing/server-environment";
import { checkWebHost } from "@tuki/testing/web-host";
import { discoverWebHost } from "../host.ts";

test("a missing executable fails promptly without a private link", () => {
  const result = spawnSync(process.execPath, [startWeb], {
    env: serverEnvironment({ TUKI_SERVER_BIN: join(tmpdir(), crypto.randomUUID()) }),
    windowsHide: true,
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Could not start Tuki/);
});

test("closing web before discovery exits cannot restart the API monitor", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tuki-discovery-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const info = { pid: process.pid, port: 4321, clientToken: crypto.randomUUID() };
  await writeFile(join(root, "running.json"), JSON.stringify(info));
  // Hold the discovery child open until the launcher has received EOF and closed its pipe.
  const fixture = join(root, "discovery.mjs");
  const event = { event: "standalone", profile: root, port: info.port, attached: true };
  const child =
    "process.stdin.resume(); console.log(JSON.stringify(" + JSON.stringify(event) + "))";
  await writeFile(
    fixture,
    `import cp from "node:child_process";
     import { syncBuiltinESMExports } from "node:module";
     const spawn = cp.spawn;
     cp.spawn = (_, args, options) => spawn(process.execPath, ["-e", ${JSON.stringify(child)}], options);
     syncBuiltinESMExports();`,
  );
  const site = spawn(
    process.execPath,
    ["--import", pathToFileURL(fixture).href, startWeb, "--exit-on-stdin-eof"],
    {
      env: serverEnvironment({ TUKI_DATA_DIR: root, TUKI_WORKSPACE: root }),
      windowsHide: true,
      timeout: 5000,
      killSignal: "SIGKILL",
    },
  );
  const exited = once(site, "exit");
  const output = createInterface({ input: site.stdout })[Symbol.asyncIterator]();
  assert.ok((await output.next()).value?.includes("tuki pair --local"));
  site.stdin.end();
  await exited;
  assert.equal(site.exitCode, 0, "the stopped launcher retained its API monitor");
  assert.ok(!existsSync(join(root, "web.json")));
});

test("simultaneous web starts recover a stale address and share one owner", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tuki-web-race-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const web = join(root, "web.json");
  await writeFile(web, JSON.stringify({ serverPid: 1, pid: 1, port: 1, apiPort: 1 }));
  const hosts = [1, 2].map(() => {
    const child = spawn(process.execPath, [startWeb, "--exit-on-stdin-eof"], {
      env: serverEnvironment({ TUKI_DATA_DIR: root, TUKI_WORKSPACE: root }),
      windowsHide: true,
      timeout: 15000,
    });
    return { child, exited: once(child, "exit") };
  });
  try {
    const links = await Promise.all(
      hosts.map(async ({ child }) => {
        const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
        assert.ok((await output.next()).value?.includes("tuki pair --local"));
        return (await output.next()).value;
      }),
    );
    assert.ok(links[0] && links[0] === links[1]);
    const { pid } = JSON.parse(await readFile(web, "utf8"));
    const other = hosts.find(({ child }) => child.pid !== pid)!;
    await other.exited;
    assert.equal(other.child.exitCode, 0);
    assert.ok((await fetch(links[0])).ok);
  } finally {
    for (const { child } of hosts) child.stdin.end();
    await Promise.all(hosts.map(({ exited }) => exited));
  }
  assert.ok(!existsSync(web));
  assert.ok(!existsSync(join(root, "running.json")));
});

test("web recovers after a crash and follows an independent API until that owner exits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tuki-api-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const env = serverEnvironment({ TUKI_DATA_DIR: root, TUKI_WORKSPACE: root });
  const api = spawn(binary, ["--standalone", "--exit-on-stdin-eof"], {
    env,
    windowsHide: true,
    timeout: 15000,
  });
  const exited = once(api, "exit");
  try {
    const events = createInterface({ input: api.stdout })[Symbol.asyncIterator]();
    const event = JSON.parse((await events.next()).value!);
    assert.deepEqual(event, {
      event: "standalone",
      profile: root,
      port: event.port,
      attached: false,
    });
    const launch = () =>
      spawn(process.execPath, [startWeb], { env, windowsHide: true, timeout: 10000 });
    const first = launch();
    const stopped = once(first, "exit");
    const initial = createInterface({ input: first.stdout })[Symbol.asyncIterator]();
    assert.ok((await initial.next()).value?.includes("tuki pair --local"));
    first.kill("SIGKILL");
    await stopped;
    const address = join(root, "web.json");
    assert.equal(JSON.parse(await readFile(address, "utf8")).pid, first.pid);
    const site = launch();
    const finished = once(site, "exit");
    const output = createInterface({ input: site.stdout })[Symbol.asyncIterator]();
    assert.ok((await output.next()).value?.includes("tuki pair --local"));
    assert.equal(JSON.parse(await readFile(address, "utf8")).pid, site.pid);
    api.stdin.end();
    await finished;
    assert.equal(site.exitCode, 0);
    assert.ok(!existsSync(join(root, "web.json")));
  } finally {
    api.stdin.end();
    await exited;
  }
});

test("standalone web owns one profile and only attaches to its live host", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tuki-web-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const env = serverEnvironment({
    TUKI_DATA_DIR: root,
    TUKI_WORKSPACE: "",
    TUKI_MANAGED_HOME: join(root, "ignored"),
    TUKI_TOKEN: "ignore-inherited-token",
    TUKI_CLIENT_TOKEN: "ignore-inherited-link",
    TUKI_HOST: "invalid-host",
    TUKI_PORT: "invalid-port",
    TUKI_BROWSER_HOST: "invalid-host",
    TUKI_CODEX_COMMAND: "invalid-command",
    TUKI_CLAUDE_ADAPTER: undefined,
    TUKI_CODEX_ADAPTER: undefined,
    TUKI_ACP_PROXY_CHAINS: undefined,
  });
  const file = join(root, "running.json");
  const attach = () =>
    spawnSync(process.execPath, [startWeb], {
      env: { ...env, TUKI_ACP_PROXY_CHAINS: join(root, "missing.json") },
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
  // A stale descriptor alone must never cause the new owner to print its link.
  await writeFile(file, "incomplete");
  const host = spawn(process.execPath, [startWeb, "--exit-on-stdin-eof"], {
    env: { ...env, NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE },
    windowsHide: true,
    timeout: 20000,
  });
  const exited = once(host, "exit");
  try {
    const lines = createInterface({ input: host.stdout });
    const output = lines[Symbol.asyncIterator]();
    assert.ok(
      (await output.next()).value?.includes("tuki pair --local"),
      "missing pairing instructions",
    );
    const link = (await output.next()).value;
    const descriptor = await readFile(file, "utf8");
    const { pid, port, token, clientToken: web } = JSON.parse(descriptor);
    assert.notEqual(pid, host.pid);
    const browser = JSON.parse(await readFile(join(root, "web.json"), "utf8"));
    assert.equal(browser.pid, host.pid);
    assert.equal(browser.apiPort, port);
    assert.notEqual(browser.port, port);
    assert.ok(/^[a-f0-9]{64}$/.test(token) && /^[a-f0-9]{64}$/.test(web) && token !== web);
    assert.ok(link === "http://127.0.0.1:" + browser.port + "/" && !link.includes(web));
    const site = "http://127.0.0.1:" + browser.port;
    const page = await fetch(site);
    assert.ok(page.ok);
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.doesNotMatch(await page.text(), /data-paired/);
    for (const route of [
      "/health",
      "/mcp",
      "/browser/host",
      "/pair",
      "/host.ts",
      "/assets/host.ts",
    ])
      assert.equal((await fetch(site + route)).status, 404);
    for (const route of [
      "/",
      "/index.html",
      "/assets/example.js",
      "/sw.js",
      "/manifest.webmanifest",
    ])
      for (const method of ["GET", "POST"])
        assert.equal((await fetch("http://127.0.0.1:" + port + route, { method })).status, 404);
    assert.ok(existsSync(join(root, "managed", "scratch")));
    assert.ok(!existsSync(join(root, "ignored")));
    const second = attach();
    assert.equal(second.status, 0);
    assert.ok(second.stdout.trim().endsWith(link) && !second.stdout.includes(token));
    assert.ok((await readFile(file, "utf8")) === descriptor);
    const address = join(root, "web.json");
    await checkWebHost(
      address,
      async () => !!(await discoverWebHost(address, JSON.parse(descriptor))),
    );
    const saved = await readFile(address, "utf8");
    await writeFile(address, JSON.stringify({ ...browser, launcherPid: process.pid }));
    const refused = attach();
    assert.equal(refused.status, 1);
    assert.ok(!refused.stdout, "unexpected private link");
    await writeFile(address, saved);
    assert.equal(attach().status, 0);
    await writeFile(file, JSON.stringify({ pid, port, token }));
    const incompatible = attach();
    assert.equal(incompatible.status, 1);
    assert.ok(!incompatible.stdout && !incompatible.stderr.includes(token));
    await writeFile(
      file,
      JSON.stringify({ ...JSON.parse(descriptor), clientToken: "invalid\nlink" }),
    );
    const invalid = attach();
    assert.equal(invalid.status, 1);
    assert.ok(!invalid.stdout && !invalid.stderr.includes(token));
    await writeFile(file, JSON.stringify({ ...JSON.parse(descriptor), port: 1 }));
    const unavailable = attach();
    assert.equal(unavailable.status, 1);
    assert.ok(!unavailable.stdout && !unavailable.stderr.includes(web));
    assert.equal(await (await fetch("http://127.0.0.1:" + port + "/health")).text(), "ok");
  } finally {
    host.stdin.end();
    await exited;
  }
  assert.equal(host.exitCode, 0);
  assert.ok(!existsSync(file));
  assert.ok(!existsSync(join(root, "web.json")));
});

test("web attaches to a bare server using its default link and leaves ownership intact", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tuki-bare-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const data = join(root, "profile");
  const env = serverEnvironment({
    TUKI_DATA_DIR: data,
    TUKI_WORKSPACE: root,
    TUKI_HOST: "127.0.0.1",
    TUKI_PORT: "0",
    TUKI_TOKEN: undefined,
    TUKI_CLIENT_TOKEN: undefined,
    TUKI_ACP_PROXY_CHAINS: undefined,
  });
  const denied = spawnSync(binary, [], { env, windowsHide: true, timeout: 5000 });
  assert.equal(denied.status, 1);
  assert.ok(!existsSync(data), "rejected raw startup must leave the profile untouched");
  const host = spawn(binary, ["--exit-on-stdin-eof"], {
    env: { ...env, TUKI_TOKEN: crypto.randomUUID() },
    windowsHide: true,
    timeout: 20000,
  });
  const exited = once(host, "exit");
  try {
    const lines = createInterface({ input: host.stdout });
    const line = (await lines[Symbol.asyncIterator]().next()).value;
    assert.ok(line, "missing launch event");
    const ready = JSON.parse(line);
    assert.equal(ready.event, "listening");
    const file = join(data, "running.json");
    const { pid, clientToken } = JSON.parse(await readFile(file, "utf8"));
    const site = spawn(process.execPath, [startWeb, "--exit-on-stdin-eof"], {
      env,
      windowsHide: true,
      timeout: 10000,
    });
    const finished = once(site, "exit");
    try {
      const output = createInterface({ input: site.stdout })[Symbol.asyncIterator]();
      assert.ok((await output.next()).value?.includes("tuki pair --local"));
      const link = (await output.next()).value;
      assert.ok(link && !new URL(link).hash && !link.includes(clientToken));
      assert.notEqual(new URL(link).port, String(ready.port));
      assert.ok((await fetch(link)).ok);
    } finally {
      site.stdin.end();
      await finished;
    }
    assert.equal(site.exitCode, 0);
    assert.equal(JSON.parse(await readFile(file, "utf8")).pid, pid);
    assert.equal((await fetch("http://127.0.0.1:" + ready.port + "/health")).status, 200);
  } finally {
    host.stdin.end();
    await exited;
  }
  assert.equal(host.exitCode, 0);
});

if (process.platform !== "win32") {
  test("SIGTERM remains a hard stop for a desktop-owned server", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "tuki-desktop-term-"));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const host = spawn(binary, ["--exit-on-stdin-eof"], {
      env: serverEnvironment({
        TUKI_DATA_DIR: root,
        TUKI_WORKSPACE: root,
        TUKI_TOKEN: crypto.randomUUID(),
      }),
      timeout: 10000,
      killSignal: "SIGKILL",
    });
    const exited = once(host, "exit");
    const lines = createInterface({ input: host.stdout });
    const line = (await lines[Symbol.asyncIterator]().next()).value;
    assert.ok(line, "missing launch event");
    assert.equal(JSON.parse(line).event, "listening");
    host.kill();
    await exited;
    assert.equal(host.signalCode, "SIGTERM");
  });

  test("SIGTERM stops a web owner even when the parent keeps stdin open", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "tuki-term-"));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const host = spawn(process.execPath, [startWeb, "--exit-on-stdin-eof"], {
      env: serverEnvironment({ TUKI_DATA_DIR: root, TUKI_WORKSPACE: root }),
      timeout: 10000,
      killSignal: "SIGKILL",
    });
    const exited = once(host, "exit");
    const lines = createInterface({ input: host.stdout });
    assert.ok((await lines[Symbol.asyncIterator]().next()).value?.includes("tuki pair --local"));
    const { port } = JSON.parse(await readFile(join(root, "running.json"), "utf8"));
    assert.equal(await (await fetch("http://127.0.0.1:" + port + "/health")).text(), "ok");
    host.kill("SIGTERM");
    await exited;
    assert.equal(host.exitCode, 0);
    assert.ok(!existsSync(join(root, "running.json")));
  });
}

import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { createServer, request, type OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { gzipSync, brotliCompressSync } from "node:zlib";
import { serve } from "./host.ts";

test("a competing command cannot claim an address while the launcher is starting", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "site-launch-"));
  const { path } = dir;
  const previous = JSON.stringify({ pid: 1, serverPid: 1, port: 1, apiPort: 1 });
  const address = join(path, "web.json");
  await writeFile(address, previous);
  await writeFile(join(path, "index.html"), "<title>Example</title>");
  await writeFile(
    join(path, "running.json"),
    JSON.stringify({
      pid: process.ppid,
      launcherPid: process.ppid,
      port: 4321,
      clientToken: crypto.randomUUID(),
    }),
  );
  await assert.rejects(async () => {
    const site = await serve(path, path, 4321);
    await site.close?.();
  }, /launcher has not finished starting/);
  assert.equal(await readFile(address, "utf8"), previous);
});

test("concurrent callers attaching to an independent API replace a stale address only once", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "site-attach-"));
  const { path } = dir;
  const api = {
    pid: process.ppid,
    launcherPid: null,
    port: 4321,
    clientToken: crypto.randomUUID(),
  };
  const address = join(path, "web.json");
  await writeFile(join(path, "running.json"), JSON.stringify(api));
  await writeFile(join(path, "index.html"), "<title>Example</title>");
  await writeFile(address, JSON.stringify({ serverPid: 1, pid: 1, port: 1, apiPort: 1 }));
  const start = () => serve(path, path, api.port);
  const sites = await Promise.all(Array.from({ length: 8 }, start));
  try {
    assert.equal(sites.filter((site) => site.close).length, 1, "only one caller may own the site");
    assert.ok(
      sites.every((site) => !("clientToken" in site)),
      "neither launch nor reuse returns credentials",
    );
    const descriptor = JSON.parse(await readFile(address, "utf8"));
    assert.ok(sites.every((site) => site.port === descriptor.port));
    assert.ok((await fetch("http://127.0.0.1:" + descriptor.port)).ok);
  } finally {
    await Promise.all(sites.map((site) => site.close?.()));
  }
  const replacement = await start();
  assert.ok(replacement.close);
  try {
    // Late cleanup by the first owner must leave the replacement published.
    await Promise.all(sites.map((site) => site.close?.()));
    assert.equal(JSON.parse(await readFile(address, "utf8")).port, replacement.port);
  } finally {
    await replacement.close();
  }
});

for (const status of [200, 503]) {
  test(
    "an API replacement during a host probe prevents " + (status === 200 ? "reuse" : "takeover"),
    async () => {
      await using dir = await mkdtempDisposable(join(tmpdir(), "site-replaced-"));
      const { path } = dir;
      const api = {
        pid: process.ppid,
        launcherPid: null,
        port: 4321,
        clientToken: crypto.randomUUID(),
      };
      const running = join(path, "running.json");
      await writeFile(running, JSON.stringify(api));
      await writeFile(join(path, "index.html"), "Example");
      using lock = new DatabaseSync(join(path, "web.lock"));
      lock.exec("BEGIN IMMEDIATE");
      await using listener = createServer(async (_, res) => {
        await writeFile(running, JSON.stringify({ ...api, clientToken: crypto.randomUUID() }));
        lock.exec("ROLLBACK");
        res.writeHead(status, { "X-Tuki-Host": String(process.pid) }).end();
      });
      listener.listen(0, "127.0.0.1");
      await once(listener, "listening");
      const address = listener.address();
      assert.ok(address && typeof address !== "string");
      await writeFile(
        join(path, "web.json"),
        JSON.stringify({
          pid: process.pid,
          launcherPid: null,
          serverPid: api.pid,
          apiPort: api.port,
          port: address.port,
          phoneUnavailable: false,
        }),
      );
      await assert.rejects(async () => {
        const site = await serve(path, path, api.port);
        await site.close?.();
      }, /server changed/);
    },
  );
}

test("the local web port survives restarts and a temporary conflict", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "site-restart-"));
  const { path } = dir;
  const api = {
    pid: process.ppid,
    launcherPid: null,
    port: 4321,
    clientToken: crypto.randomUUID(),
  };
  await writeFile(join(path, "running.json"), JSON.stringify(api));
  await writeFile(join(path, "index.html"), '<html lang="en"><title>Example</title></html>');
  const start = () => serve(path, path, api.port);
  const first = await start();
  await first.close!();
  const second = await start();
  try {
    assert.equal(second.port, first.port, "reopen the same browser origin");
  } finally {
    await second.close!();
  }
  const busy = createServer();
  busy.listen(first.port, "127.0.0.1");
  await once(busy, "listening");
  try {
    const fallback = await start();
    try {
      assert.notEqual(fallback.port, first.port);
      const page = await fetch("http://127.0.0.1:" + fallback.port);
      assert.match(await page.text(), /data-temporary-port="true"/);
      assert.equal((await start()).port, fallback.port);
      assert.equal(
        await readFile(join(path, "web.port"), "utf8"),
        String(first.port),
        "keep the original port for recovery",
      );
    } finally {
      await fallback.close!();
    }
  } finally {
    busy.close();
    await once(busy, "close");
  }
  const recovered = await start();
  try {
    assert.equal(recovered.port, first.port, "a temporary port must not replace the saved port");
    const page = await fetch("http://127.0.0.1:" + recovered.port);
    assert.doesNotMatch(await page.text(), /data-temporary-port/);
  } finally {
    await recovered.close!();
  }
});

test("a paired listener keeps its configured port when it matches the saved local port", async (t) => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "site-paired-"));
  const { path } = dir;
  const reserve = createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  t.mock.property(process, "env", { ...process.env, TUKI_REMOTE_PORT: String(port) });
  await writeFile(join(path, "web.port"), String(port));
  await writeFile(join(path, "index.html"), '<html lang="en"></html>');
  await writeFile(
    join(path, "running.json"),
    JSON.stringify({
      pid: process.ppid,
      launcherPid: null,
      port: 4321,
      remotePort: 4322,
      clientToken: crypto.randomUUID(),
    }),
  );
  try {
    await assert.rejects(serve(path, path, 4321), { code: "EADDRINUSE" });
    const owner = await serve(path, path, 4321, true);
    try {
      assert.equal(owner.phoneUnavailable, true);
      const reused = await serve(path, path, 4321, true);
      assert.equal(reused.close, undefined);
      assert.equal(reused.port, owner.port);
      assert.equal(reused.phoneUnavailable, true, "reuse must preserve the phone outage");
    } finally {
      await owner.close?.();
    }
  } finally {
    reserve.close();
    await once(reserve, "close");
  }
  const site = await serve(path, path, 4321);
  try {
    const html = async (p: number) => (await fetch("http://127.0.0.1:" + p)).text();
    const paired = await html(port);
    assert.match(paired, /data-paired="true"/);
    assert.doesNotMatch(paired, /data-temporary-port/);
    const local = await html(site.port);
    assert.match(local, /data-temporary-port="true"/);
    assert.doesNotMatch(local, /data-paired/);
  } finally {
    await site.close!();
  }
});

/** A web host in front of two stand-ins for the backend's listeners. */
async function site(t: TestContext) {
  const dir = await mkdtempDisposable(join(tmpdir(), "site-"));
  const { path } = dir;
  t.after(() => dir.remove());
  await writeFile(join(path, "index.html"), '<html lang="en"><title>Example</title></html>');
  const calls: string[] = [];
  const upgrades: { to: string; origin?: string; cookie?: string }[] = [];
  const listener = async (name: string) => {
    const api = createServer((req, res) => {
      calls.push(name + req.url);
      res.writeHead(204).end();
    });
    api.on("upgrade", ({ url, headers: { origin, cookie } }, socket) => {
      upgrades.push({ to: name + url, origin, cookie });
      socket.end("HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\n\r\n");
    });
    api.listen(0, "127.0.0.1");
    await once(api, "listening");
    const bound = api.address();
    assert.ok(bound && typeof bound !== "string");
    return { port: bound.port, close: () => api.close() };
  };
  const api = await listener("local");
  const phone = await listener("paired");
  t.after(() => {
    api.close();
    phone.close();
  });
  const front = await listener("fixture");
  front.close();
  t.mock.property(process, "env", { ...process.env, TUKI_REMOTE_PORT: String(front.port) });
  await writeFile(
    join(path, "running.json"),
    JSON.stringify({
      pid: process.ppid,
      launcherPid: null,
      port: api.port,
      remotePort: phone.port,
      clientToken: crypto.randomUUID(),
    }),
  );
  const { port, close } = await serve(path, path, api.port);
  assert.ok(close);
  return {
    path,
    calls,
    upgrades,
    close,
    local: "http://127.0.0.1:" + port,
    apiOrigin: "http://127.0.0.1:" + api.port,
    paired: "http://127.0.0.1:" + front.port,
  };
}

test("only the paired listener serves the phone entry", async (t) => {
  const { path, calls, close, local, paired } = await site(t);
  try {
    assert.doesNotMatch(await (await fetch(local)).text(), /data-paired/);
    assert.match(
      await (await fetch(paired)).text(),
      /data-paired="true"/,
      "paired page missing marker",
    );
    await writeFile(join(path, "index.html"), '<html lang="en"><title>Updated</title></html>');
    assert.match(await (await fetch(local + "/?after=build")).text(), /Updated/);
    assert.equal((await fetch(paired + "/visual/abc")).status, 404);
    assert.equal((await fetch(local + "/pair", { method: "POST" })).status, 404);
    assert.equal((await fetch(local + "/visual/abc")).status, 404);
    assert.equal(
      (
        await fetch(paired + "/pair", {
          method: "POST",
          headers: { origin: "https://phone.example" },
          body: "{}",
        })
      ).status,
      204,
    );
    assert.deepEqual(calls, ["paired/pair"]);
  } finally {
    await close();
  }
});

test("a linked host reaches only its own address and a web page never does", async (t) => {
  const { upgrades, close, local, paired, apiOrigin } = await site(t);
  async function upgrade(address: string, path: string, headers: OutgoingHttpHeaders = {}) {
    const req = request(address + path, {
      headers: { connection: "Upgrade", upgrade: "websocket", ...headers },
    }).end();
    const [response] = await Promise.race([once(req, "upgrade"), once(req, "response")]);
    response.destroy();
    return response.statusCode;
  }
  const origin = "https://phone.example";
  try {
    const cookie = "__Host-tuki=private";
    assert.equal(await upgrade(paired, "/host", { cookie }), 101);
    assert.equal(await upgrade(paired, "/client", { origin, cookie }), 101);
    assert.equal(await upgrade(local, "/client", { origin: local, cookie }), 101);
    assert.deepEqual(upgrades, [
      { to: "paired/host", origin: undefined, cookie: undefined },
      { to: "paired/client", origin, cookie },
      { to: "local/paired-client", origin: apiOrigin, cookie: undefined },
    ]);
    for (const [address, path, headers] of [
      [paired, "/host", { origin }],
      [paired, "/host", { origin: "null" }],
      [paired, "/host", { origin: "" }],
      [paired, "/host", { upgrade: "other" }],
      [paired, "/host/", {}],
      [paired, "/host?query", {}],
      [paired, "/client", {}],
      [paired, "/browser?token=abc", { origin }],
      [local, "/browser?token=abc", { origin: local }],
      [local, "/host", {}],
      [local, "/host", { origin: local }],
      [local, "/client", {}],
      [local, "/client", { origin }],
    ] as const)
      assert.equal(await upgrade(address, path, headers), 403, path + JSON.stringify(headers));
    assert.equal((await fetch(paired + "/host")).status, 404);
    assert.equal(upgrades.length, 3);
  } finally {
    await close();
  }
});

test("both listeners only serve public filenames and single asset names", async (t) => {
  const { path, close, local, paired } = await site(t);
  try {
    await mkdir(join(path, "assets"));
    for (const file of ["assets/.hidden-Abcd1234.js", "assets/js", "assets/app.js", "other.js"])
      await writeFile(join(path, file), "fixture");
    for (const origin of [local, paired]) {
      for (const route of [
        "/assets/.hidden-Abcd1234.js",
        "/assets/js",
        "/other.js",
        "/assets/../other.js",
        "/assets/%2e%2e%2fother.js",
        "/assets/sub/app.js",
        "/assets/sub\\app.js",
        "/unknown/app.js",
      ]) {
        // Send the raw path so URL normalization cannot hide a routing error.
        const req = request(origin, { path: route }).end();
        const [response] = await once(req, "response");
        response.resume();
        assert.equal(response.statusCode, 404, route);
        assert.equal(response.headers["cache-control"], "no-store");
      }
    }
  } finally {
    await close();
  }
});

test("both listeners negotiate only built assets and never cache private or missing responses", async (t) => {
  const { path, close, local, paired } = await site(t);
  try {
    const asset = "/assets/app-Abcd1234.js";
    const source = "console.log(1);".repeat(100);
    await mkdir(join(path, "assets"));
    for (const file of [asset, "/assets/app.js", "/sw.js"])
      await writeFile(join(path, file), source);
    await writeFile(join(path, asset + ".br"), brotliCompressSync(source));
    await writeFile(join(path, asset + ".gz"), gzipSync(source));
    for (const origin of [local, paired]) {
      for (const [offer, choice] of [
        ["gzip, br", "br"],
        ["gzip ; q=0.7, br ; q=0.5", "gzip"],
        ["br" + " ".repeat(4096) + "invalid, gzip", "gzip"],
        ["br;1, gzip;q=0.5", "gzip"],
        ["br;q=1;extra, gzip;q=0.5", "gzip"],
        ["br;q=0, gzip", "gzip"],
        ["br;q=0.3, gzip;q=0.9", "gzip"],
        ["gzip;q=0, *;q=0.5", "br"],
        ["identity", null],
      ] as const) {
        const headers = { "accept-encoding": offer };
        const response = await fetch(origin + asset + "?retry", { headers });
        assert.equal(response.headers.get("content-encoding"), choice);
        assert.equal(response.headers.get("vary"), "Accept-Encoding");
        assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
        assert.equal(await response.text(), source);
        const head = await fetch(origin + asset, { method: "HEAD", headers });
        for (const key of ["content-encoding", "vary", "cache-control", "content-length"])
          assert.equal(head.headers.get(key), response.headers.get(key));
        assert.equal(await head.text(), "");
      }
      assert.equal(
        (await fetch(origin + asset, { headers: { "accept-encoding": "*;q=0" } })).status,
        406,
      );
      for (const file of [
        "/",
        "/sw.js",
        "/assets/app.js",
        "/assets/missing-Abcd1234.js",
        asset + ".br",
      ]) {
        const response = await fetch(origin + file);
        assert.equal(response.headers.get("cache-control"), "no-store", file);
        if (file.endsWith(".br") || file.includes("missing")) assert.equal(response.status, 404);
      }
    }
    for (const response of [
      await fetch(local + "/visual/abc"),
      await fetch(paired + "/pair", { method: "POST" }),
    ])
      assert.equal(response.headers.get("cache-control"), "no-store");
  } finally {
    await close();
  }
});

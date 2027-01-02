/// <reference lib="es2024.promise" />
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { WebSocket } from "ws";
import {
  useServer,
  connect,
  connectViewer,
  primary,
  profileDir,
  restartAfter,
} from "@tuki/testing/workspace-rpc";
import { exchange, freePort } from "@tuki/testing/phone-host";
import { serverEnvironment } from "@tuki/testing/server-environment";
import { webHost } from "@tuki/testing/paths";

useServer();

const invite = { type: "phones", action: "pair" } as const;

test("Android and iOS pair through the web host and retain only phone permissions", async (t) => {
  await restartAfter(0, { remotePort: await freePort() });
  const dir = profileDir();
  const { port } = JSON.parse(await readFile(join(dir, "running.json"), "utf8"));
  const external = await freePort();
  const host = spawn(process.execPath, [webHost, String(port)], {
    env: serverEnvironment({
      TUKI_DATA_DIR: dir,
      TUKI_WORKSPACE: dir,
      TUKI_REMOTE_PORT: String(external),
    }),
    windowsHide: true,
    timeout: 15000,
  });
  const finished = once(host, "close");
  t.after(async () => {
    host.stdin.end();
    await finished;
    assert.equal(host.exitCode, 0);
  });
  const output = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  assert.ok((await output.next()).value, "missing web host readiness");
  const local = await primary.request({ type: "phones", action: "pairLocal" });
  assert.ok(local.origin && local.origin.startsWith("http://127.0.0.1:") && local.pair);
  const descriptor = join(dir, "web.json");
  const running = await readFile(descriptor, "utf8");
  try {
    await writeFile(descriptor, JSON.stringify({ ...JSON.parse(running), instanceId: "stale" }));
    await assert.rejects(
      primary.request({ type: "phones", action: "pairLocal" }),
      /Start the web client/,
    );
  } finally {
    await writeFile(descriptor, running);
  }
  // Failed discovery must leave the previous one-use link valid.
  const localSocket = local.origin.replace("http", "ws") + "/client";
  const localDevice = await exchange(localSocket, local.pair, { origin: local.origin });
  await assert.rejects(exchange(localSocket, local.pair, { origin: local.origin }), /4401/);
  const viewer = await connectViewer(new WebSocket(localSocket, { origin: local.origin }), {
    version: 1,
    device: localDevice,
  });
  assert.ok(viewer.views[0].remoteAccess?.workspace);
  assert.equal(viewer.views[0].remoteAccess?.terminal, false);
  assert.equal(viewer.views[0].attachmentLimitMib, 2048);
  const uploadId = crypto.randomUUID();
  const uploadThread = viewer.views[0].selected;
  await viewer.request({
    type: "thread",
    threadId: uploadThread,
    action: {
      type: "uploadChunk",
      uploadId,
      name: "notes.csv",
      offset: 0,
      size: 512 * 1024 * 1024 + 1,
      data: "YQ==",
    },
  });
  await viewer.request({
    type: "thread",
    threadId: uploadThread,
    action: { type: "cancelUpload", uploadId },
  });
  await assert.rejects(viewer.request({ type: "phones", action: "pairLocal" }), /unavailable/);
  await assert.rejects(
    viewer.request({
      type: "thread",
      threadId: viewer.views[0].selected,
      action: {
        type: "setAccessDefault",
        provider: "claude",
        value: "bypassPermissions",
        revision: "old",
        expected: null,
      },
    }),
    /unavailable/,
  );
  await assert.rejects(
    viewer.request({ type: "clearAccessDefault", provider: "claude", revision: "old" }),
    /unavailable/,
  );
  const list = () => primary.request({ type: "phones", action: "list" });
  const [client] = (await list()).devices;
  assert.ok(client?.online);
  await viewer.close();
  await t.waitFor(async () => assert.ok(!(await list()).devices[0]?.online));
  await primary.request({ type: "phones", action: "revoke", id: client.id });
  const address = "127.0.0.1:" + external;
  assert.equal((await fetch("http://" + address + "/admin", { method: "POST" })).status, 404);
  const page = await fetch("http://" + address);
  assert.equal(page.headers.get("x-tuki-host"), String(host.pid));
  const html = await page.text();
  assert.match(html, /data-paired="true"/);
  const entry = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(entry, "missing built module");
  const asset = new URL(entry, page.url);
  const plain = await fetch(asset, { headers: { "Accept-Encoding": "identity" } });
  const script = await plain.text();
  assert.ok(script.length > 512);
  for (const encoding of ["gzip", "br"]) {
    const encoded = await fetch(asset, { headers: { "Accept-Encoding": encoding } });
    assert.equal(encoded.headers.get("content-encoding"), encoding);
    assert.equal(encoded.headers.get("vary"), "Accept-Encoding");
    assert.equal(encoded.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.ok(Number(encoded.headers.get("content-length")) < Buffer.byteLength(script));
    assert.equal(await encoded.text(), script);
  }
  const url = "ws://" + address + "/client";
  const threadId = primary.views[0].selected;
  for (const origin of ["https://localhost", "capacitor://localhost"]) {
    const { pair } = await primary.request(invite);
    const device = await exchange(url, pair, { origin });
    const phone = await connectViewer(new WebSocket(url, { origin }), {
      version: 1,
      device,
      selected: threadId,
    });
    const draft = "Shared from " + origin;
    await phone.request({ type: "thread", threadId, action: { type: "setDraft", draft } });
    await assert.rejects(
      phone.request({ type: "thread", threadId, action: { type: "deleteThread" } }),
      /unavailable on a paired phone/,
    );
    await phone.close();
    const fresh = await connect(threadId);
    assert.equal(fresh.views[0].threads[threadId]?.draft, draft);
    await fresh.close();
  }
});

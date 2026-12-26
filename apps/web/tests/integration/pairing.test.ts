/// <reference lib="es2024.promise" />
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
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
  const address = "127.0.0.1:" + external;
  assert.equal((await fetch("http://" + address + "/admin", { method: "POST" })).status, 404);
  const page = await fetch("http://" + address);
  assert.equal(page.headers.get("x-tuki-host"), String(host.pid));
  assert.match(await page.text(), /data-paired="true"/);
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

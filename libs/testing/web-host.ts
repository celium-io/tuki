import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { RunningWebHost } from "@tuki/protocol";

/** Exercise each launcher's discovery path while the real owner keeps serving. */
export async function checkWebHost(file: string, available: () => Promise<boolean>) {
  const original = await readFile(file, "utf8");
  const host: RunningWebHost = JSON.parse(original);
  assert.ok(host.instanceId);
  const check = async (patch: object, expected: boolean, label: string) => {
    await writeFile(file, JSON.stringify({ ...host, ...patch }));
    assert.equal(await available(), expected, label);
  };
  let status = 200;
  let pid: number | null = host.pid;
  let instance = host.instanceId;
  await using other = createServer((req, res) => {
    assert.equal(req.method, "HEAD");
    assert.equal(req.url, "/");
    assert.equal(req.headers.authorization, undefined);
    if (pid !== 0) res.setHeader("X-Tuki-Host", String(pid));
    if (instance) res.setHeader("X-Tuki-Instance", instance);
    res.writeHead(status, { Location: "http://127.0.0.1:" + host.port }).end();
  });
  other.listen(0, "127.0.0.1");
  await once(other, "listening");
  const address = other.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  try {
    assert.equal(await available(), true);
    await check({ launcherPid: process.pid }, false, "different live launcher");
    await check({ launcherPid: undefined }, host.launcherPid === null, "omitted launcher");
    await check({ serverPid: process.pid }, false, "different API process");
    await check({ apiPort: port }, false, "different API port");
    await check({ port: host.apiPort }, false, "API address");
    await check({ phoneUnavailable: undefined }, false, "missing phone status");
    await check({ phoneUnavailable: "false" }, false, "malformed phone status");
    await check({ instanceId: "previous" }, false, "stale listener");
    status = 503;
    await check({ port }, false, "failed page with matching headers");
    status = 302;
    await check({ port }, false, "redirect to the actual host");
    status = 200;
    pid = null;
    await check({ port, pid }, false, "null PID with matching headers");
    pid = process.pid;
    await check({ port }, false, "wrong PID header");
    pid = host.serverPid;
    await check({ port, pid }, false, "API cannot be its own web host");
    pid = spawnSync(process.execPath, ["-e", ""], { windowsHide: true }).pid;
    assert.ok(pid > 0);
    await check({ port, pid }, false, "dead host with matching headers");
    instance = "";
    pid = 0;
    await check({ port }, false, "unrelated listener");
    pid = host.pid;
    await check({ port }, false, "copied PID without the listener identity");
    pid = process.pid;
    await check({ port, pid, instanceId: undefined }, true, "compatible older host");
    await check({ port, pid, instanceId: null }, true, "no listener identity on either side");
  } finally {
    await writeFile(file, original);
  }
  assert.equal(await available(), true, "restored host");
}

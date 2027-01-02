import assert from "node:assert/strict";
import { execFileSync, execSync, fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("a locked production copy starts on loopback and removes its private file on shutdown", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "push-relay-"));
  const cwd = dir.path;
  for (const name of ["package.json", "package-lock.json", "relay.ts"])
    copyFileSync(new URL("../" + name, import.meta.url), join(cwd, name));

  const manifest = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  for (const version of Object.values<string>(manifest.dependencies))
    assert.match(version, /^\d+\.\d+\.\d+$/);
  const lock = JSON.parse(readFileSync(join(cwd, "package-lock.json"), "utf8"));
  for (const [path, pkg] of Object.entries<{ resolved: string; integrity: string }>(
    lock.packages,
  )) {
    if (!path) continue;
    assert.match(pkg.resolved, /^https:\/\/registry\.npmjs\.org\//);
    assert.match(pkg.integrity, /^sha512-/);
  }
  execSync("npm ci --omit=dev --ignore-scripts --no-audit --no-fund", {
    cwd,
    timeout: 120000,
    windowsHide: true,
  });

  const file = join(cwd, "relay.json");
  const env = {
    SystemRoot: process.env.SystemRoot,
    HOME: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    TUKI_PUSH_RELAY_FILE: file,
  };
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import { ApnsClient, Notification } from "apns2"; import { getMessaging } from "firebase-admin/messaging"; import { initializeApp, applicationDefault } from "firebase-admin/app";',
    ],
    { cwd, env, windowsHide: true },
  );
  const failed = spawnSync(process.execPath, ["relay.ts"], {
    cwd,
    windowsHide: true,
    env,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(failed.status, 1);
  assert.equal(
    failed.stderr.trim(),
    "Cannot start the phone relay. Check sender settings, packages and relay file.",
  );
  assert.equal(existsSync(file), false);

  // Windows terminates a child on kill(). Deliver the same event inside Node there.
  const windows = process.platform === "win32";
  const relay = fork("relay.ts", [], {
    cwd,
    windowsHide: true,
    env: { ...env, FCM_PROJECT_ID: "example-project" },
    silent: true,
    execArgv: windows
      ? ["--import", 'data:text/javascript,process.once("message",()=>process.emit("SIGTERM"))']
      : [],
  });
  const exited = once(relay, "exit");
  const signal = AbortSignal.timeout(20000);
  signal.addEventListener("abort", () => relay.kill("SIGKILL"), { once: true });
  try {
    const [line] = await Promise.race([once(relay.stdout!, "data", { signal }), exited]);
    assert.equal(String(line).trim(), "Phone relay listening on loopback.");
    const { port } = JSON.parse(readFileSync(file, "utf8"));
    const response = await fetch("http://127.0.0.1:" + port + "/push", { method: "POST", signal });
    assert.equal(response.status, 401);
    if (windows) relay.send("stop");
    else relay.kill("SIGTERM");
    assert.deepEqual(await exited, [0, null]);
    assert.equal(existsSync(file), false);
  } finally {
    if (relay.exitCode === null && relay.signalCode === null) relay.kill("SIGKILL");
    await exited;
  }
});

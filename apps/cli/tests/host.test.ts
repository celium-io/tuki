import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { serverEnvironment } from "@tuki/testing/server-environment";
import { exercise, exe } from "./journey.ts";

const program = resolve(
  import.meta.dirname,
  "../../..",
  process.env.CARGO_TARGET_DIR || "target",
  "debug",
  exe,
);

test("headless administration, private pairing and restart", { timeout: 90000 }, async () => {
  using root = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "tuki-host-"));
  const physical = join(root.path, "temp");
  const alias = join(root.path, "alias");
  mkdirSync(physical);
  symlinkSync(physical, alias, "junction");
  await exercise(program, alias);
});

test(
  "a damaged device database leaves the local workspace available with a warning",
  { timeout: 60000 },
  async () => {
    using dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "tuki-cli-devices-"));
    const profile = join(dir.path, "profile");
    const workspace = join(dir.path, "workspace");
    mkdirSync(profile);
    mkdirSync(workspace);
    const database = join(profile, "phones.sqlite3");
    const original = "unreadable private device contents";
    writeFileSync(database, original);
    const env = serverEnvironment({
      TUKI_DATA_DIR: profile,
      TUKI_WORKSPACE: workspace,
      TUKI_CODEX_ADAPTER: undefined,
      TUKI_CLAUDE_ADAPTER: undefined,
    });
    const invoke = (...args: string[]) =>
      spawnSync(program, args, { env, encoding: "utf8", timeout: 15000, windowsHide: true });
    const host = spawn(program, ["--json", "serve", "--local", "--exit-on-stdin-eof"], {
      env,
      windowsHide: true,
    });
    const exit = once(host, "exit");
    let errors = "";
    host.stderr.on("data", (chunk) => (errors += chunk));
    try {
      const first = await createInterface({ input: host.stdout })[Symbol.asyncIterator]().next();
      assert.equal(
        first.done,
        false,
        "Local hosting must survive an unreadable device list. " + errors,
      );
      const ready = JSON.parse(first.value);
      assert.equal(ready.origin, null);
      assert.equal(ready.browser, true);
      assert.equal(ready.pairedDevices, null);
      assert.match(ready.warning, /saved devices/i);
      assert.ok(!ready.warning.includes(original) && !ready.warning.includes(profile));
      const status = invoke("--json", "status");
      assert.equal(status.status, 0, status.stderr);
      assert.deepEqual(JSON.parse(status.stdout), ready);
      const human = invoke("status");
      assert.equal(human.status, 0, human.stderr);
      assert.ok(human.stdout.includes(ready.warning));
      assert.equal(invoke("--json", "projects", "list").status, 0);
      for (const args of [["list"], ["revoke", "example"]]) {
        const result = invoke("--json", "devices", ...args);
        assert.equal(result.status, 1);
        const { error } = JSON.parse(result.stderr);
        assert.ok(error && !ready.warning.includes(error));
      }
    } finally {
      host.stdin.end();
      await exit;
    }
    assert.equal(host.exitCode, 0, errors);
    const remote = invoke(
      "--json",
      "serve",
      "--lan",
      "--origin",
      "https://host.example",
      "--exit-on-stdin-eof",
    );
    assert.equal(remote.status, 1, "Remote startup must still fail when the registry is damaged");
    assert.equal(readFileSync(database, "utf8"), original);
  },
);

test("an occupied Tailscale port is the only reported problem", { timeout: 90000 }, () => {
  using dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "tuki-cli-tailscale-"));
  const profile = join(dir.path, "profile");
  const workspace = join(dir.path, "workspace");
  mkdirSync(workspace);
  // Stand in for the installed command so the test never reaches a real tailnet.
  const command = join(dir.path, process.platform === "win32" ? "tailscale.exe" : "tailscale");
  copyFileSync(process.execPath, command);
  const served = join(dir.path, "served");
  const replies = join(dir.path, "replies.mjs");
  writeFileSync(
    replies,
    `import { basename } from "node:path";
import { writeFileSync } from "node:fs";
if (basename(process.execPath).startsWith("tailscale")) {
  const args = process.argv.slice(1).join(" ");
  if (args.endsWith("serve status --json")) console.log('{"TCP":{"8443":{"HTTPS":true}}}');
  else if (args.endsWith("status --json"))
    console.log('{"BackendState":"Running","Self":{"DNSName":"host.example.ts.net."}}');
  else writeFileSync(${JSON.stringify(served)}, args);
  process.exit();
}`,
  );
  const env = serverEnvironment({
    TUKI_DATA_DIR: profile,
    TUKI_WORKSPACE: workspace,
    NODE_OPTIONS: "--import=" + pathToFileURL(replies).href,
  });
  const path = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  env[path] = dir.path + delimiter + env[path];
  const host = spawnSync(program, ["--json", "serve", "--tailscale"], {
    env,
    encoding: "utf8",
    timeout: 60000,
    windowsHide: true,
  });
  assert.equal(host.status, 1, host.stderr);
  const errors = host.stderr.split("\n").filter((line) => line.startsWith("{"));
  assert.deepEqual(
    errors.map((line) => JSON.parse(line)),
    [{ error: "Tailscale already uses this port. Choose another --https-port." }],
  );
  assert.equal(existsSync(served), false, "Never replace the existing mapping");
});

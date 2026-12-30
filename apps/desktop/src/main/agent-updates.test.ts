import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  catalog,
  installed,
  managedInstall,
  platform,
  setAutomatic,
  updateScope,
} from "./registry.ts";

const payload = "agent fixture, never executed";
const sha256 = createHash("sha256").update(payload).digest("hex");
function release(version: string, extra = {}) {
  const archive = "https://example.invalid/org/tool/releases/v" + version + "/tool.exe";
  return catalog({
    agents: [
      {
        id: "test",
        name: "Example",
        version,
        distribution: {
          binary: { [platform]: { archive, cmd: "tool.exe", sha256, ...extra } },
        },
      },
    ],
  })[0]!;
}
function fixture(t: TestContext) {
  const base = mkdtempDisposableSync(join(tmpdir(), "tuki-updates-"));
  t.after(() => base.remove());
  const download = t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0]) => {
    const response = new Response(payload);
    Object.defineProperty(response, "url", { value: url });
    return response;
  });
  return { base: base.path, download };
}

test("automatic upgrades require consent, an unchanged distribution and an increasing stable version", async (t) => {
  const { base, download } = fixture(t);
  const { agent } = await managedInstall(base, release("1.0.9"));
  const key = agent.installId;
  const next = release("1.0.10");
  assert.equal((await installed(base, key)).automatic, false);
  await assert.rejects(managedInstall(base, next, key), /manual review/);
  await setAutomatic(base, key, true);
  for (const rejected of [
    release("1.0.9"),
    release("1.0.8"),
    release("1.0.10-beta"),
    release("1.0.10+build"),
    release("1.0.010"),
    release("1.0.10", { archive: "https://example.invalid/other/tool/releases/v1.0.10/tool.exe" }),
    release("1.0.10", { sha256: undefined }),
    release("1.0.10", { cmd: "different" }),
    release("1.0.10", { args: ["--unsafe"] }),
    release("1.0.10", { env: { FILE_PATH: "secret" } }),
    { ...next, name: "Someone else" },
    { ...next, id: "other" },
  ])
    await assert.rejects(managedInstall(base, rejected, key), /manual review/);
  assert.equal(download.mock.callCount(), 1);
  const updated = await managedInstall(base, next, key);
  assert.notEqual(updated.agent.installId, key);
  assert.equal((await installed(base, updated.agent.installId)).automatic, true);
  assert.equal(await readFile(updated.agent.command[0]!, "utf8"), payload);
  assert.equal((await installed(base, key)).version, "1.0.9");
  await assert.rejects(installed(base, "../other"));
});

test("revocation during download and checksum failures discard the candidate directory", async (t) => {
  const { base, download } = fixture(t);
  const {
    agent: { installId },
  } = await managedInstall(base, release("1.0.0"));
  await setAutomatic(base, installId, true);
  await assert.rejects(
    managedInstall(base, release("1.0.1", { sha256: "0".repeat(64) }), installId),
    /checksum/,
  );
  download.mock.mockImplementationOnce(async (url: Parameters<typeof fetch>[0]) => {
    await setAutomatic(base, installId, false);
    const response = new Response(payload);
    Object.defineProperty(response, "url", { value: url });
    return response;
  });
  await assert.rejects(managedInstall(base, release("1.0.1"), installId), /manual review/);
  assert.deepEqual(await readdir(base), [installId]);
  assert.equal((await installed(base, installId)).automatic, false);
  const { agent } = await managedInstall(base, release("1.0.1", { sha256: undefined }));
  await assert.rejects(setAutomatic(base, agent.installId, true), /manually/);
});

test("package identity includes distribution, publisher and exact version pins", () => {
  const scope = (version: string, pkg: string, kind = "npx") =>
    updateScope(
      catalog({
        agents: [
          { id: "sample", name: "Sample", version, distribution: { [kind]: { package: pkg } } },
        ],
      })[0]!,
    );
  const npm = scope("1.0.0", "@owner/name@1.0.0");
  assert.ok(npm);
  assert.equal(scope("1.0.1", "@owner/name@1.0.1"), npm);
  assert.notEqual(scope("1.0.1", "@other/name@1.0.1"), npm);
  assert.equal(scope("1.0.1", "@owner/name@latest"), undefined);
  assert.equal(scope("1.0.1", "agent==1.0.1", "uvx"), scope("1.0.2", "agent==1.0.2", "uvx"));
  assert.notEqual(scope("1.0.1", "agent==1.0.1", "uvx"), scope("1.0.1", "agent@1.0.1"));
});

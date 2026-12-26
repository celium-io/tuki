import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { createHash } from "node:crypto";
import { agents } from "./agents.ts";
import { installed, platform, registryUrl, setAutomatic } from "./registry.ts";
import { providerIdForRelease, registryInstallation } from "@tuki/client/shared/agentRegistry";

const windows = process.platform === "win32";
const bin = windows ? ".exe" : "";
const accept = async () => true;

async function fixture(t: TestContext) {
  const root = mkdtempDisposableSync(join(tmpdir(), "tuki local & programs "));
  t.after(() => root.remove());
  const dir = await realpath(root.path);
  const providers = agents(dir, undefined, ["relative", dir]);
  const program = async (name: string, mode = 0o755) => {
    const file = join(dir, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "fixture only");
    if (!windows) await chmod(file, mode);
    return file;
  };
  return { dir, providers, program };
}

test("detection runs no programs, grants no access and ignores unlaunchable files", async (t) => {
  const { providers, program, dir } = await fixture(t);
  const network = t.mock.method(globalThis, "fetch", async () =>
    assert.fail("Unexpected download"),
  );
  await program("claude.cmd");
  if (!windows) await program("claude", 0o644);
  await mkdir(join(dir, "codex-acp" + bin));
  assert.deepEqual(await providers.detect(), []);
  const adapter = await program("claude-agent-acp" + bin);
  const choice = { source: "detected", id: "claude", adapter: true, cli: false };
  const review = t.mock.fn(async () => false);
  assert.deepEqual(await providers.detect(), [
    { id: "claude", name: "Claude Code", cli: false, adapter: true },
  ]);
  assert.equal(review.mock.callCount(), 0);
  assert.equal(await providers.install(choice, review), undefined);
  assert.equal(review.mock.callCount(), 1);
  const cli = await program("claude" + bin);
  await assert.rejects(providers.install(choice, review), /Scan again/);
  assert.equal(review.mock.callCount(), 1);
  assert.deepEqual(await providers.detect(), [
    { id: "claude", name: "Claude Code", cli: true, adapter: true },
  ]);
  const selected = await providers.install(
    { ...choice, cli: true, command: ["unexpected"], name: "untrusted" },
    async ({ name, kind, details }) => {
      assert.equal(name, "Claude Code");
      assert.equal(kind, "local");
      assert.deepEqual(details, [
        ["ACP adapter", adapter],
        ["Local CLI", cli],
        ["Requires", "Claude Code 2.1.327 or newer"],
      ]);
      return true;
    },
  );
  assert.deepEqual(selected, {
    id: "claude",
    agent: {
      name: "Claude Code",
      version: "Local",
      enabled: true,
      command: [adapter],
      env: { CLAUDE_CODE_EXECUTABLE: cli },
    },
  });
  await rm(adapter);
  await assert.rejects(providers.install({ ...choice, cli: true }, review), /Scan again/);
  await assert.rejects(providers.install({ ...choice, id: "other" }, review));
  assert.equal(network.mock.callCount(), 0);
});

test(
  "Windows npm shims resolve to known scripts and native CLI paths without a shell",
  {
    skip: !windows,
  },
  async (t) => {
    const { providers, program } = await fixture(t);
    await program("codex.cmd");
    await program("codex-acp.cmd");
    await program("claude.cmd");
    assert.deepEqual(await providers.detect(), []);
    const node = await program("node.exe");
    const script = await program("node_modules/@agentclientprotocol/codex-acp/dist/index.js");
    const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
    const cli = await program(
      "node_modules/@openai/codex/node_modules/@openai/codex-win32-" +
        process.arch +
        "/vendor/" +
        arch +
        "-pc-windows-msvc/bin/codex.exe",
    );
    await program("node_modules/@anthropic-ai/claude-code/bin/claude.exe");
    const found = await providers.detect();
    assert.deepEqual(found, [
      { id: "claude", name: "Claude Code", cli: true, adapter: false },
      { id: "codex", name: "Codex", cli: true, adapter: true },
    ]);
    const selected = await providers.install({ ...found[1], source: "detected" }, accept);
    assert.deepEqual(selected?.agent.command, [node, script]);
    assert.deepEqual(selected?.agent.env, { CODEX_PATH: cli });
  },
);

test("a CLI alone needs separate adapter approval and retains its binding across updates", async (t) => {
  const { providers, program, dir } = await fixture(t);
  const cli = await program("codex" + bin);
  const base = join(dir, "agents");
  const payload = "not a real agent";
  const sha256 = createHash("sha256").update(payload).digest("hex");
  let version = "1.0.0";
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    const archive = "https://example.invalid/org/tool/releases/v" + version + "/program.exe";
    if (url === registryUrl)
      return Response.json({
        agents: [
          {
            id: "codex-acp",
            name: "Codex",
            version,
            distribution: { binary: { [platform]: { cmd: "program.exe", archive, sha256 } } },
          },
        ],
      });
    assert.equal(url, archive);
    return Object.defineProperty(new Response(payload), "url", { value: archive });
  });
  const [found] = await providers.detect();
  assert.deepEqual(found, { id: "codex", name: "Codex", cli: true, adapter: false });
  const choice = { ...found, source: "detected" };
  assert.deepEqual(calls, []);
  assert.equal(
    await providers.install(choice, async ({ kind, details }) => {
      assert.equal(kind, "adapter");
      const fields = Object.fromEntries(details);
      assert.equal(fields["Local CLI"], cli);
      assert.match(fields.Source ?? "", /https:\/\/example\.invalid/);
      assert.match(fields["ACP adapter"] ?? "", /1\.0\.0/);
      return false;
    }),
    undefined,
  );
  assert.deepEqual(calls, [registryUrl]);
  assert.deepEqual(await readdir(dir), ["codex" + bin]);
  const selected = await providers.install(choice, accept);
  assert.ok(selected && "installId" in selected.agent);
  assert.equal(selected.id, "codex");
  assert.deepEqual(selected.agent.env, { CODEX_PATH: cli });
  assert.equal(await readFile(selected.agent.command[0]!, "utf8"), payload);
  const installId = selected.agent.installId;
  assert.equal((await installed(base, installId)).automatic, false);
  version = "1.0.1";
  await providers.catalog();
  const update = {
    source: "registry",
    id: "codex-acp",
    provider: "codex",
    version,
    installId,
    automatic: true,
  };
  await assert.rejects(providers.install(update, accept), /manual review/);
  await assert.rejects(providers.install({ ...update, installId: undefined }, accept), /changed/);
  await setAutomatic(base, installId, true);
  const next = await providers.install(update, async () => assert.fail("Already approved"));
  assert.ok(next && "installId" in next.agent);
  assert.equal(next.id, selected.id);
  assert.deepEqual(next.agent.env, selected.agent.env);
  const previous = {
    ...update,
    provider: "registry-codex-acp",
    installId: undefined,
    automatic: false,
  };
  const legacy = await providers.install(previous, accept);
  assert.equal(legacy?.id, "registry-codex-acp");
  assert.deepEqual(legacy?.agent.env, {});
  assert.equal(providerIdForRelease("codex-acp"), "codex");
  assert.equal(providerIdForRelease("claude-acp"), "claude");
  assert.equal(providerIdForRelease("other"), "registry-other");
  const configured = { id: "codex", name: "Codex", version, enabled: true, revision: "current" };
  const old = { ...configured, id: "registry-codex-acp", revision: "old" };
  assert.equal(registryInstallation([configured], "codex-acp"), configured);
  assert.equal(registryInstallation([configured, old], "codex-acp"), old);
  assert.equal(registryInstallation([configured, old], "codex-acp", "current"), configured);
  assert.equal(registryInstallation([configured, old], "codex-acp", "old"), old);
  assert.equal(registryInstallation([configured, old], "codex-acp", "stale"), undefined);
});

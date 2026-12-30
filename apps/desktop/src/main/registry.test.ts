import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { catalog, inside, install, managedInstall, npmExecutable, platform } from "./registry.ts";

const sample = { id: "sample", version: "1.0.0", name: "Example" };
const archive = "https://example.invalid/agent.exe";

test("packaged npm and its child scripts work without system Node and persist no app path", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "tuki app with spaces "));
  t.after(() => rm(base, { recursive: true, force: true }));
  const runtime = join(base, "Tuki 1.0");
  await symlink(dirname(process.execPath), runtime, "junction");
  const node = join(runtime, basename(process.execPath));
  const npm = join(base, "npm fixture.cjs");
  await writeFile(
    npm,
    `const { mkdirSync, writeFileSync } = require("node:fs");
     const { execFileSync } = require("node:child_process");
     const { delimiter } = require("node:path");
     const folder = "node_modules/@example/agent/";
     mkdirSync(folder, { recursive: true });
     writeFileSync(folder + "package.json", JSON.stringify({ name: "@example/agent", version: "1.0.0", bin: "index.js" }));
     writeFileSync(folder + "index.js", JSON.stringify({
       args: process.argv.slice(2),
       path: process.env.PATH.split(delimiter),
       child: execFileSync("node", ["-p", "process.version"], { encoding: "utf8" }).trim(),
     }));`,
  );
  const spec = { package: "@example/agent@1.0.0", args: ["--acp", "two words"] };
  const [entry] = catalog({ agents: [{ ...sample, distribution: { npx: spec } }] });
  assert.ok(entry);
  const path = process.env.PATH;
  process.env.PATH = base;
  try {
    const agents = join(base, "profile", "agents");
    const { agent } = await managedInstall(agents, entry, undefined, { node, npm });
    const [program, script, ...args] = agent.command;
    assert.equal(program, "tuki:node");
    assert.deepEqual(args, spec.args);
    assert.deepEqual(agent.env, {});
    assert.equal(JSON.stringify(agent).includes("Tuki 1.0"), false);
    assert.ok(script);
    const report = JSON.parse(await readFile(script, "utf8"));
    assert.deepEqual(report.path, [runtime, base]);
    assert.equal(report.child, process.version);
    assert.deepEqual(report.args.slice(0, 2), ["install", "--prefix"]);
    assert.equal(report.args.at(-1), spec.package);
    assert.equal(report.args.includes("--ignore-scripts"), false);
    assert.equal(process.env.PATH, base);
    for (const source of [
      "@example/agent@latest",
      "@example/agent@v1.0.0",
      "@../agent@1.0.0",
      "agent==1.0.0",
    ]) {
      await assert.rejects(
        managedInstall(agents, { ...entry, source }, undefined, { node, npm }),
        /exact version/,
      );
    }
    await assert.rejects(
      managedInstall(agents, { ...entry, source: "@example/agent@2.0.0" }, undefined, {
        node,
        npm,
      }),
      /identity mismatch/,
    );
    await assert.rejects(managedInstall(agents, entry, undefined, { node, npm: npm + ".missing" }));
    assert.deepEqual(await readdir(agents), [agent.installId]);
  } finally {
    process.env.PATH = path;
  }
});
function binary(extra = {}) {
  return {
    ...sample,
    distribution: { binary: { [platform]: { archive, cmd: "./agent.exe", ...extra } } },
  };
}
test("registry selects the current platform and validates IDs, packages, and sources", () => {
  const agents = catalog({
    agents: [
      binary(),
      { ...binary(), id: "../other" },
      binary({ archive: "file:///untrusted.exe" }),
      { ...sample, distribution: { npx: { package: "@example/agent@1.2.3", args: ["--acp"] } } },
      { ...sample, distribution: { npx: { package: "--prefix=/tmp" } } },
      { ...sample, distribution: { uvx: { package: "agent==1.2.3" } } },
      { ...sample, distribution: { binary: {} } },
    ],
  });
  assert.deepEqual(
    agents.map((a) => a.kind),
    ["binary", "unsupported", "npm", "uvx", "unsupported"],
  );
  assert.equal(agents[2]?.source, "@example/agent@1.2.3");
  assert.equal(agents[1]!.source, undefined);
  assert.throws(() => inside(tmpdir(), "../outside.exe"));
  const npx = { package: "agent@latest" };
  const [unavailable, fallback] = catalog({
    agents: [
      { ...sample, distribution: { npx } },
      { ...sample, distribution: { npx, uvx: { package: "agent==1.0.0" } } },
    ],
  });
  assert.equal(unavailable?.kind, "unsupported");
  assert.equal(unavailable?.source, undefined);
  assert.equal(fallback?.kind, "uvx");
  assert.equal(fallback?.source, "agent==1.0.0");
});

test("binary install checks hashes, keeps ACP arguments separate and removes failed installs", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "tuki-install-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const content = "test fixture, never executed";
  t.mock.method(globalThis, "fetch", async () => {
    const result = new Response(content);
    Object.defineProperty(result, "url", { value: archive });
    return result;
  });
  const sha256 = createHash("sha256").update(content).digest("hex");
  const agent = (opts: {
    sha256?: string;
    cmd?: string;
    args?: string[];
    env?: Record<string, string>;
  }) => {
    const [entry] = catalog({ agents: [binary(opts)] });
    assert.ok(entry);
    return entry;
  };
  await assert.rejects(install(agent({ sha256: "0".repeat(64) }), base), /checksum/);
  await assert.rejects(install(agent({ cmd: "../outside" }), base), /inside/);
  assert.deepEqual(await readdir(base), []);
  const installed = await install(
    agent({ sha256, args: ["acp", "--process-per-session"], env: { AGENT_MODE: "on" } }),
    base,
  );
  assert.ok(installed.command[0]);
  assert.equal(await readFile(installed.command[0], "utf8"), content);
  assert.deepEqual(installed.command.slice(1), ["acp", "--process-per-session"]);
  assert.deepEqual(installed.env, { AGENT_MODE: "on" });
});

test("installed npm adapters match the reviewed package and resolve one executable", async (t) => {
  const cases = JSON.parse(
    await readFile(new URL("../../../../libs/testing/npm-packages.json", import.meta.url), "utf8"),
  );
  const root = await mkdtemp(join(tmpdir(), "tuki-npm-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = "@example/agent";
  const folder = join(root, "node_modules", name);
  await mkdir(join(folder, "folder"), { recursive: true });
  for (const file of ["run.js", "other.js", "../outside.js"])
    await writeFile(join(folder, file), "fixture");
  for (const { expected, ...fields } of cases) {
    const manifest = JSON.stringify({ name, version: "1.0.0", ...fields });
    await writeFile(join(folder, "package.json"), manifest);
    const result = npmExecutable(root, name, "1.0.0");
    if (expected) assert.equal(await result, await realpath(join(folder, expected)), manifest);
    else await assert.rejects(result, manifest);
  }
  await symlink(dirname(folder), join(folder, "outside"), "junction");
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ name, version: "1.0.0", bin: "outside/outside.js" }),
  );
  await assert.rejects(npmExecutable(root, name, "1.0.0"), /inside/);
});

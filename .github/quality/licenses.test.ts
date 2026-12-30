import assert from "node:assert/strict";
import { test } from "node:test";
import { permitted, relayViolations, violations } from "./licenses.ts";

test("license expressions pass only with an allowed alternative or every required term", () => {
  for (const expression of [
    "MIT",
    "MIT OR GPL-3.0",
    "Apache-2.0 AND MIT",
    "BSD-3-Clause",
    "CC0-1.0",
    "(MIT AND Zlib)",
  ])
    assert.ok(permitted(expression), expression);
  for (const expression of [
    "GPL-3.0",
    "MIT AND GPL-3.0",
    "Unknown",
    "MIT with additional restrictions",
    "MIT AND",
    "MIT GPL-3.0",
    "(MIT",
    "SEE LICENSE IN MIT",
    "",
    "SEE LICENSE IN LICENSE.md",
    "MIT AND Apache-2.0 OR GPL-3.0",
    "GPL-2.0 WITH Classpath-exception-2.0",
  ])
    assert.equal(permitted(expression), false, expression);
});

test("an allowed alternative cannot turn an operator into a license", () => {
  const packages = [{ name: "example", versions: ["1.0.0"] }];
  for (const term of ["AND", "OR", "WITH", "with", "AND+", "GPL++"]) {
    for (const expression of [`MIT OR ${term}`, `(${term} OR MIT)`]) {
      assert.deepEqual(violations({ [expression]: packages }), ["example@1.0.0: " + expression]);
    }
  }
  assert.deepEqual(violations({ "GPL-3.0+ OR MIT": packages }), []);
});

test("unlisted and unknown production licenses fail", () => {
  const report = {
    MIT: [{ name: "kept", versions: ["1.0.0"] }],
    "(MIT OR Apache-2.0)": [{ name: "dual", versions: ["2.0.0"] }],
    Unknown: [
      { name: "@anthropic-ai/claude-agent-sdk", versions: ["1.0.0"] },
      { name: "@anthropic-ai/claude-agent-sdk-linux-x64", versions: ["1.0.0"] },
      {
        name: "@anthropic-ai/claude-agent-sdk-unreviewed",
        versions: ["1.0.0"],
      },
      {
        name: "@anthropic-ai/claude-agent-sdk-extra/evil",
        versions: ["1.0.0"],
      },
      { name: "mystery", versions: ["0.1.0", "0.2.0"] },
    ],
    "GPL-3.0": [{ name: "copyleft", versions: ["3.0.0"] }],
  };
  assert.deepEqual(violations(report), [
    "@anthropic-ai/claude-agent-sdk-extra/evil: agent must be installed separately",
    "@anthropic-ai/claude-agent-sdk-linux-x64: agent must be installed separately",
    "@anthropic-ai/claude-agent-sdk-unreviewed: agent must be installed separately",
    "@anthropic-ai/claude-agent-sdk: agent must be installed separately",
    "copyleft@3.0.0: GPL-3.0",
    "mystery@0.1.0,0.2.0: Unknown",
  ]);
  assert.deepEqual(violations({}), ["pnpm reported no production packages"]);
  assert.deepEqual(violations({ MIT: [] }), ["pnpm reported no production packages"]);
  const sdk = [{ name: "@anthropic-ai/claude-agent-sdk", versions: ["1.0.0"] }];
  assert.deepEqual(violations({ Proprietary: sdk }), [
    "@anthropic-ai/claude-agent-sdk: agent must be installed separately",
  ]);
});

test("the local mobile build exception covers only the reviewed biometric plugin", () => {
  const name = "@capgo/capacitor-native-biometric";
  const plugin = { name, versions: ["9.0.2"] };
  assert.equal(permitted("MPL-2.0"), false);
  assert.deepEqual(violations({ "MPL-2.0": [plugin] }), []);
  for (const entry of [
    { ...plugin, name: name + "-other" },
    { name, versions: ["9.0.3"] },
    { name, versions: ["9.0.2", "9.0.3"] },
    { name, versions: [] },
  ]) {
    assert.deepEqual(violations({ "MPL-2.0": [entry] }), [
      entry.name + "@" + entry.versions.join(",") + ": MPL-2.0",
    ]);
  }
  for (const license of ["Unknown", "GPL-3.0", "MPL-2.0 AND GPL-3.0"])
    assert.deepEqual(violations({ [license]: [plugin] }), [name + "@9.0.2: " + license]);
});

test("only the reviewed updater dependencies may use their bundled license notices", () => {
  for (const [license, name, version] of [
    ["Python-2.0", "argparse", "2.0.1"],
    ["BlueOak-1.0.0", "graceful-fs", "4.2.12"],
    ["BlueOak-1.0.0", "sax", "1.8.1"],
  ] as const) {
    assert.deepEqual(violations({ [license]: [{ name, versions: [version] }] }), []);
    assert.equal(violations({ [license]: [{ name, versions: ["9.9.9"] }] }).length, 1);
    assert.equal(violations({ [license]: [{ name: "other", versions: [version] }] }).length, 1);
  }
});

test("even permissively licensed agents require an explicit installation", () => {
  for (const name of [
    "@openai/codex",
    "@openai/codex-win32-x64",
    "@agentclientprotocol/claude-agent-acp",
    "@agentclientprotocol/codex-acp",
  ]) {
    assert.deepEqual(violations({ MIT: [{ name, versions: ["1.0.0"] }] }), [
      name + ": agent must be installed separately",
    ]);
  }
});

test("the standalone relay checks nested licenses and limits exceptions to reviewed releases", () => {
  assert.deepEqual(
    relayViolations({
      "node_modules/limiter": { version: "1.1.5" },
      "node_modules/lru-cache": { version: "11.6.8", license: "BlueOak-1.0.0" },
      "node_modules/example/node_modules/limiter": { version: "1.1.6" },
      "node_modules/example/node_modules/lru-cache": {
        version: "11.6.9",
        license: "BlueOak-1.0.0",
      },
      "node_modules/example": { version: "1.0.0", license: "GPL-3.0" },
    }),
    ["example@1.0.0: GPL-3.0", "limiter@1.1.6: Unknown", "lru-cache@11.6.9: BlueOak-1.0.0"],
  );
});

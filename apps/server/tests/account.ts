// Account-only peer. A separate process handles each request, so derive the
// effective status from completed operations in this test's disposable profile.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const lines = createInterface({ input: process.stdin });
if (process.argv.includes("--sign-in")) {
  assert.equal(process.env.TUKI_TEST_SIGN_IN, "terminal");
  assert.equal(process.env.TUKI_TEST_ACCOUNT_LOG, undefined);
  console.log("Account terminal ready");
  for await (const line of lines) {
    if (line === "check") console.log("Terminal input received");
  }
  process.exit(0);
}
const version = Number(process.env.TUKI_TEST_ACCOUNT_ACP);
const log = process.env.TUKI_TEST_ACCOUNT_LOG;
assert.ok([1, 2].includes(version) && log);
const preview = version === 2;
const external = process.env.TUKI_TEST_EXTERNAL_AUTH === "1";
for await (const line of lines) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result: unknown) =>
    console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  if (method === "initialize") {
    if (!preview && params.protocolVersion === 2) {
      reply({ protocolVersion: 1, agentCapabilities: {} });
      continue;
    }
    assert.equal(params.protocolVersion, version);
    const key = preview ? "methodId" : "id";
    assert.ok(
      (preview ? params.capabilities : params.clientCapabilities).auth.terminal,
    );
    if (external) {
      const supported = readFileSync(log, "utf8") !== "status_unavailable";
      const capabilities = supported ? { auth: { status: {} } } : {};
      reply({
        protocolVersion: version,
        ...(preview
          ? { info: { name: "account", version: "1" }, capabilities }
          : { agentCapabilities: capabilities }),
        authMethods: [],
      });
      continue;
    }
    reply({
      protocolVersion: version,
      ...(preview
        ? {
            info: { name: "account", version: "1" },
            capabilities: { auth: { status: {} }, quota: {} },
          }
        : {
            agentCapabilities: { auth: { status: {}, logout: {} }, quota: {} },
          }),
      authMethods: [
        { type: "agent", [key]: "work", name: "Sign in to Work" },
        {
          type: "terminal",
          [key]: "terminal",
          name: "Sign in via terminal",
          args: ["--sign-in"],
          env: preview
            ? [{ name: "TUKI_TEST_SIGN_IN", value: "terminal" }]
            : { TUKI_TEST_SIGN_IN: "terminal" },
        },
      ],
    });
  } else if (external) {
    assert.equal(method, "auth/status");
    const state = readFileSync(log, "utf8");
    assert.notEqual(state, "status_unavailable");
    reply({ state });
  } else if (method === (preview ? "auth/login" : "authenticate")) {
    assert.deepEqual(params, { methodId: "work" });
    appendFileSync(log, "sign-in\n");
    reply({});
  } else if (method === (preview ? "auth/logout" : "logout")) {
    appendFileSync(log, "sign-out\n");
    reply({});
  } else if (method === "auth/status") {
    const active = readFileSync(log, "utf8").endsWith("sign-in\n");
    reply({
      state: active ? "authenticated" : "unauthenticated",
      accounts: active ? [{ label: "Work", active: true }] : [],
    });
  } else if (method === "quota/status") {
    reply({
      pools: [
        {
          poolId: "work",
          label: "Work",
          meters: [{ meterId: "requests", usedPercent: 30 }],
        },
      ],
    });
  } else {
    assert.fail("Unexpected account method " + method);
  }
}

// Scripted ACP proxy. The SDK conductor owns routing and request ID translation.
import { appendFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";

const name = process.argv[2];
for (const key of [
  "TUKI_TOKEN",
  "TUKI_CLIENT_TOKEN",
  "tuki_CLIENT_TOKEN",
  "TUKI_DATA_DIR",
  "TUKI_WORKFLOW_KEYS_FILE",
  "TUKI_REMOTE_ORIGIN",
  "TUKI_REMOTE_PORT",
  "TUKI_PUSH_RELAY_FILE",
  "TUKI_ACP_PROXY_CHAINS",
  "TUKI_CODEX_COMMAND",
  "PRIVATE_ADAPTER_VAR",
]) {
  assert.ok(!process.env[key], key);
}
assert.equal(process.env.PROXY_NAME, name);
const send = (message: object) =>
  console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
let question, initialized;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  const { id, method, params } = message;
  // In the opt-in live smoke test, record only the requested operation names.
  if (process.argv[3] && ["session/options", "session/new"].includes(method))
    appendFileSync(process.argv[3], method + "\n");
  if (!initialized) {
    assert.equal(method, "proxy/initialize");
    initialized = true;
  }
  if (!method) {
    if (id === question) assert.equal(message.result.action, "accept");
    send(message);
  } else if (method === "proxy/successor") {
    if (params.method === "elicitation/create") {
      question = id;
      params.params.message += " " + name;
    }
    send({ id, method: params.method, params: params.params });
  } else if (method === "proxy/initialize" && name === "incompatible") {
    send({
      id,
      error: { code: -32601, message: "Proxy initialization refused" },
    });
  } else {
    if (method === "session/prompt") {
      const prompt = params.prompt[0];
      assert.equal(prompt.text, name === "first" ? "ask" : "ques");
      prompt.text = name === "first" ? "ques" : "questions";
    }
    send({
      id,
      method: "proxy/successor",
      params: {
        method: method === "proxy/initialize" ? "initialize" : method,
        params,
      },
    });
  }
}

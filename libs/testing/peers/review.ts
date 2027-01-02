// Scripted ACP peer for isolated diff reviews. Never imports a provider.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";

const agent = process.argv.at(-1);
let model = "Standard";
const settings = () => ({
  configOptions: [
    {
      id: "model",
      type: "select",
      name: "Model",
      currentValue: model,
      options: (agent === "Test reviewer" ? ["Standard"] : ["Standard", "Detailed"]).map(
        (value) => ({ name: value, value }),
      ),
    },
  ],
});
let server!: { name: string; url: string; headers: { value: string }[] };
const send = (value: unknown) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...(value as object) }) + "\n");
async function rpc(method: string, params: object = {}) {
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: server.headers[0]!.value,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).result;
}
const call = (name: string, args: object) => rpc("tools/call", { name, arguments: args });
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result: unknown) => send({ id, result });
  const say = (text: string) =>
    send({
      method: "session/update",
      params: {
        sessionId: "isolated",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        },
      },
    });
  if (method === "initialize") {
    assert(!params.clientCapabilities.fs?.readTextFile && !params.clientCapabilities.terminal);
    reply({
      protocolVersion: 1,
      agentCapabilities: {
        mcpCapabilities: { http: true },
        sessionCapabilities: { systemPrompt: {}, _meta: { ephemeral: {} } },
      },
    });
  } else if (method === "session/new") {
    assert.equal(params.mcpServers.length, 1);
    server = params.mcpServers[0];
    reply({ sessionId: "isolated", ...settings() });
  } else if (method === "session/set_config_option") {
    assert.equal(params.sessionId, "isolated");
    assert.equal(params.configId, "model");
    assert.equal(params.value, "Detailed");
    assert.equal(agent, "Test assistant");
    model = params.value;
    reply(settings());
  } else if (method === "session/prompt") {
    const text = params.prompt[0].text;
    if (text === "/mcp") {
      const { tools } = await rpc("tools/list");
      const names = tools.map((tool: { name: string }) => tool.name);
      assert.deepEqual(names, ["report_finding"]);
      assert.equal((await call("report_finding", {})).isError, true);
      say(
        "**MCP servers:** 1 (1 connected)\n**Connected**\n- `" +
          server.name +
          "`: " +
          tools.length +
          " tools",
      );
    } else {
      if (process.argv[2] === "--hold-review") while (existsSync(process.argv[3]!)) await delay(20);
      const { lines } = JSON.parse(text);
      if (process.argv[2] === "--expect-lines")
        assert.deepEqual(lines, JSON.parse(process.argv[3]!));
      const { file, revision, side, line } = lines.find(
        (l: { side: string }) => l.side !== "context",
      );
      const finding = {
        file,
        revision,
        side,
        line,
        severity: "high",
        finding: agent + " found a missing check.",
      };
      assert.equal((await call("report_finding", { ...finding, line: 0 })).isError, true);
      assert.equal((await call("report_finding", { ...finding, file: "other.txt" })).isError, true);
      assert.equal(
        (await call("report_finding", { ...finding, severity: "urgent" })).isError,
        true,
      );
      assert.equal((await call("report_finding", { ...finding, extra: true })).isError, true);
      assert.equal((await call("workspace", {})).isError, true);
      assert.equal((await call("report_finding", finding)).isError, undefined);
      say("Review complete.");
    }
    reply({ stopReason: "end_turn" });
  }
}

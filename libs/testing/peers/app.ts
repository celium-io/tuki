// Scripted ACP peer for isolated app turns. Never imports a provider.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import type { AppRow, AppRowKey } from "@tuki/protocol";

const [agent, model] = process.argv.slice(-2);
let server!: { name: string; url: string; headers: { value: string }[] };
const send = (value: unknown) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...(value as object) }) + "\n");
async function rpc(method: string, params: object = {}) {
  const response = await fetch(server.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: server.headers[0]!.value },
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
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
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
    reply({ sessionId: "isolated" });
  } else if (method === "session/prompt") {
    const text = params.prompt[0].text;
    if (text === "/mcp") {
      const { tools } = await rpc("tools/list");
      assert(
        tools.every((t: { name: string }) =>
          ["app_describe", "app_query", "app_get", "app_propose_changes"].includes(t.name),
        ),
      );
      say(
        "**MCP servers:** 1 (1 connected)\n**Connected**\n- `" +
          server.name +
          "`: " +
          tools.length +
          " tools",
      );
    } else {
      const { view, selected, message, history } = JSON.parse(text) as {
        view: string;
        selected: AppRowKey[];
        message: string;
        history: unknown[];
      };
      if (message === "Wait") continue;
      const info = JSON.parse((await call("app_describe", {})).content[0].text);
      const flag = info.views
        .find((v: { id: string }) => v.id === view)
        .fields.find((f: { kind: { type: string } }) => f.kind.type === "boolean");
      const result = await call("app_query", { view });
      const items = JSON.parse(result.content[0].text).items as AppRow[];
      if (message === "How many items are in the kit?") {
        say("There are " + items.length + " items in the kit.");
        reply({ stopReason: "end_turn" });
        continue;
      }
      if (message !== "Count") {
        const rows =
          message === "Both" ? items : items.filter((r) => selected.some((s) => s.id === r.id));
        const changes =
          message === "Create"
            ? [{ view, decision: "apply", action: { type: "create", fields: { title: "New" } } }]
            : rows.map(({ id, revision }) => ({
                view,
                decision: message === "Review" ? "review" : "apply",
                action: { type: "toggle", id, revision, field: flag.id, value: true },
              }));
        const proposal = await call("app_propose_changes", { changes });
        assert(!proposal.isError);
        if (message === "Both" && process.argv.length === 5) {
          while (existsSync(process.argv[2]!)) await delay(20);
        }
      }
      say(
        message === "Mark this as a favorite"
          ? "I found the trail map. Review the favorite change below."
          : agent +
              " / " +
              model +
              " · " +
              items.length +
              " records, " +
              selected.length +
              " selected, " +
              history.length +
              " previous turns.",
      );
    }
    reply({ stopReason: "end_turn" });
  }
}

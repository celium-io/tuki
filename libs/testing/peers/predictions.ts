// An agent for prompt suggestion requests, isolated as either Codex or Claude.
// The chosen model decides what it does. Each message it receives goes to the
// log. A file named after the log changes its settings.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const log = process.env.TUKI_TEST_SUGGESTIONS ?? process.argv[2];
assert.ok(log, "Missing prediction trace path");
const config = process.env.CODEX_CONFIG ? JSON.parse(process.env.CODEX_CONFIG) : {};
// Servers from the user's own Codex settings. This client cannot see them.
const servers: string[] = existsSync(log + ".servers")
  ? JSON.parse(readFileSync(log + ".servers", "utf8"))
  : [];
const named = Object.keys(config.mcp_servers ?? {});
const send = (data: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
const record = (event: string, fields: object = {}) =>
  appendFileSync(log, JSON.stringify({ event, ...fields }) + "\n");
const update = (sessionUpdate: string, fields: object) =>
  send({
    method: "session/update",
    params: { sessionId: "root", update: { sessionUpdate, ...fields } },
  });
const say = (text: string) => update("agent_message_chunk", { content: { type: "text", text } });

const models = [
  "large",
  "small",
  "git-text",
  "tool",
  "permission",
  "none",
  "slow",
  "failing",
  "substitute",
  "cut-off",
];
const settings: Record<string, string> = {
  model: "large",
  effort: "high",
  mode: "full-access",
};
const legacy = existsSync(log + ".legacy");
const modes = ["read-only", "full-access"];
const configOptions = () =>
  Object.entries({
    model: models,
    effort: ["low", "high"],
    ...(!legacy && { mode: modes }),
  }).map(([id, values]) => ({
    id,
    name: id,
    type: "select",
    category: id,
    currentValue: settings[id],
    options: values.map((value) => ({ value, name: value })),
  }));

function report() {
  if (existsSync(log + ".unclear")) return "Several servers are available.";
  if (!servers.length) return "No MCP servers are configured.";
  const on = servers.filter((name) => !named.includes(name));
  const off = servers.length - on.length;
  const states = [on.length && on.length + " connected", off && off + " disabled"].filter(Boolean);
  const list = on.map((name) => "- `" + name + "`: 2 tools").join("\n");
  return (
    "**MCP servers:** " + servers.length + " (" + states.join(", ") + ")\n\n**Connected**\n" + list
  );
}

const answer = (id: number, cancelled = false) => {
  const { model } = settings;
  if (!cancelled) {
    say(model === "none" ? "NONE" : '"Now run\n');
    if (model !== "none") say(" the " + model + ' tests"');
  }
  const ended = model === "cut-off" ? "max_tokens" : "end_turn";
  send({ id, result: { stopReason: cancelled ? "cancelled" : ended } });
};
const released = async (path: string) => {
  while (!existsSync(path)) await new Promise((done) => setTimeout(done, 20));
};

let pendingPrompt: number | undefined;
let slow: number | undefined;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result: unknown) => send({ id, result });
  const fail = (message: string) => send({ id, error: { code: -32603, message } });
  if (method === "initialize") {
    record("initialize", { capabilities: params.clientCapabilities });
    reply({
      protocolVersion: 1,
      agentCapabilities: {
        sessionCapabilities: existsSync(log + ".outdated")
          ? { close: {} }
          : {
              close: {},
              systemPrompt: { mode: { override: {} } },
              _meta: { ephemeral: {} },
            },
      },
    });
  } else if (method === "session/new") {
    record("new", { params, config });
    if (existsSync(log + ".hold")) await released(log + ".ready");
    if (named.some((name) => !servers.includes(name))) fail("invalid transport");
    else
      reply({
        sessionId: "root",
        configOptions: configOptions(),
        ...(legacy && {
          modes: {
            currentModeId: settings.mode,
            availableModes: modes.map((mode) => ({ id: mode, name: mode })),
          },
        }),
      });
  } else if (method === "session/set_mode") {
    settings.mode = params.modeId;
    reply({});
  } else if (method === "session/set_config_option") {
    settings[params.configId] = params.value === "substitute" ? "large" : params.value;
    reply({ configOptions: configOptions() });
  } else if (method === "session/prompt") {
    const text = params.prompt.map((block: { text?: string }) => block.text ?? "").join("\n");
    if (text === "/mcp") {
      record("check");
      say(report());
      reply({ stopReason: "end_turn" });
      continue;
    }
    record("prompt", { text, settings: { ...settings } });
    const { model } = settings;
    if (model === "git-text") {
      say(
        JSON.stringify({
          kind: "pull",
          title: "Update trails",
          body: "## Change\nUpdate trails",
        }),
      );
      reply({ stopReason: "end_turn" });
      continue;
    }
    if (model === "failing") {
      fail("Rejected with example-secret");
      continue;
    }
    if (model === "tool") update("tool_call", { toolCallId: "call", title: "Read a file" });
    if (model === "permission") {
      pendingPrompt = id;
      send({
        id: 900,
        method: "session/request_permission",
        params: {
          sessionId: "root",
          toolCall: { toolCallId: "call", title: "Run a command" },
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
        },
      });
      continue;
    }
    if (model === "slow") {
      slow = id;
      void released(log + ".release").then(() => {
        if (slow === id) answer(id);
      });
    } else answer(id);
  } else if (method === "session/cancel") {
    record("cancel");
    if (slow !== undefined) answer(slow, true);
    slow = undefined;
  } else if (method === "session/close") {
    record("close");
    reply({});
  } else if (id === 900) {
    const { result } = JSON.parse(line);
    record("permission", { outcome: result.outcome.outcome });
    say("Allowed anyway");
    send({ id: pendingPrompt, result: { stopReason: "end_turn" } });
  } else if (id !== undefined) reply({});
}

// Claude over ACP v2. It predicts the next message after each turn, unless its
// process was started with predictions off. It logs what it receives. A file
// named after the log changes what it does.
import assert from "node:assert/strict";
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout } from "node:timers/promises";

const log = process.argv[2];
assert.ok(log, "Missing trace path");
const send = (data: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
const record = (event: string, fields: object = {}) =>
  appendFileSync(log, JSON.stringify({ event, ...fields }) + "\n");
const update = (sessionUpdate: string, fields: object) =>
  send({
    method: "session/update",
    params: { sessionId: "own", update: { sessionUpdate, ...fields } },
  });

const started = { model: "large", effort: "medium", mode: "default" };
const choices = {
  effort: ["low", "medium"],
  model: ["large", "small"],
  mode: ["default", "plan", "bypassPermissions"],
};
let settings: Record<string, string> = { ...started };
const configOptions = () =>
  Object.entries(choices)
    .filter(([key]) => key !== "mode" || !existsSync(log + ".model-only"))
    .map(([configId, values]) => ({
      configId,
      name: configId,
      type: "select",
      category: configId,
      currentValue: settings[configId],
      options: values.map((value) => ({ value, name: value })),
    }));

const set = ({ configId, value }: { configId: string; value: string | { value: string } }) => {
  // A stuck mode keeps the value the process started with.
  if (configId === "mode" && existsSync(log + ".stuck")) return;
  // Another model has its own effort levels.
  if (configId === "model") settings.effort = started.effort;
  settings[configId] = typeof value === "string" ? value : value.value;
};

let offered = false;
let predicting = false;
let open = false;
let changed = false;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  // Hold the post-resume report until the next request crosses the wire.
  // A client that sends the prompt first has already used the wrong mode.
  if (changed) {
    changed = false;
    update("config_option_update", { configOptions: configOptions() });
  }
  const reply = (result: unknown) => send({ id, result });
  const fail = (message: string) => send({ id, error: { code: -32603, message } });
  if (method === "initialize") {
    offered = !!params.capabilities?.session?.promptSuggestions;
    record("initialize", { offered });
    reply({
      protocolVersion: 2,
      info: { name: "own", version: "1" },
      capabilities: {
        session: {
          prompt: {},
          mcp: { http: {} },
          ...(existsSync(log + ".no-options") ? {} : { options: {} }),
        },
      },
    });
  } else if (method === "session/new" || method === "session/resume") {
    const event = method.slice(8);
    assert.ok(!open, "a session must close before it reopens");
    record(event, { params });
    if (event === "resume" && existsSync(log + ".broken")) {
      fail("Cannot resume with example-secret");
      continue;
    }
    open = true;
    settings = { ...started };
    // Settings in a request apply without an update.
    for (const option of params.configOptions ?? []) set(option);
    predicting = offered && params._meta?.claudeCode?.options?.promptSuggestions !== false;
    while (existsSync(log + ".held")) await setTimeout(10);
    // The real adapter repeats the current state before it answers.
    if (event === "resume") update("state_update", { state: "idle" });
    reply({ sessionId: "own", configOptions: configOptions(), availableCommands: [] });
    if (event === "resume" && existsSync(log + ".changed")) {
      settings.mode = "default";
      changed = true;
    }
  } else if (method === "session/close") {
    record("close");
    open = false;
    reply({});
  } else if (method === "session/set_config_option") {
    record("set", { params });
    if (existsSync(log + ".refused")) {
      fail("Cannot confirm this setting");
      continue;
    }
    set(params);
    // The real adapter announces every change as well.
    update("config_option_update", { configOptions: configOptions() });
    reply({ configOptions: configOptions() });
  } else if (method === "session/prompt") {
    const text = params.prompt.map((block: { text?: string }) => block.text ?? "").join("\n");
    record("prompt", { text, settings: { ...settings }, predicting, key: params.idempotencyKey });
    if (existsSync(log + ".drop")) process.exit(0);
    reply({ messageId: params.idempotencyKey });
    update("state_update", { state: "running" });
    update("agent_message_chunk", {
      messageId: "reply-" + id,
      content: { type: "text", text: "Received: " + text },
    });
    const background = existsSync(log + ".background");
    if (existsSync(log + ".terminal")) {
      update("terminal_update", {
        terminalId: "build",
        command: "build",
        ...(text === "Finish terminal" && { exitStatus: { exitCode: 0 } }),
      });
    }
    if (existsSync(log + ".tool")) {
      update("tool_call_update", {
        toolCallId: "build",
        title: "Edit garden notes",
        kind: "edit",
        content: [{ type: "diff", changes: [{ operation: "modify", path: "notes.txt" }] }],
        status: text === "Finish tool" ? "completed" : "in_progress",
      });
    }
    update("state_update", {
      state: "idle",
      stopReason: "end_turn",
      ...(background && { background: [{ type: "terminal", terminalId: "build" }] }),
    });
    if (predicting)
      update("prompt_suggestions_update", {
        suggestions: [{ prompt: [{ type: "text", text: "Own next step" }] }],
      });
  } else if (id !== undefined) reply({});
}

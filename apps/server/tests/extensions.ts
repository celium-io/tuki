import assert from "node:assert/strict";
import { createInterface } from "node:readline";

const scenario = process.argv[2];
const send = (message: object) =>
  console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
const update = (sessionUpdate: string, fields: object, sessionId = "root") =>
  send({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate, ...fields } },
  });
const extra = (configId: string) => ({
  configId,
  name: "Custom",
  type: "_example/slider",
  currentValue: 1,
});
const config = (value: boolean) => [
  extra("size"),
  { configId: "fast", name: "Fast", type: "boolean", currentValue: value },
];
const unknown = { type: "_example/card", text: "opaque data" };
const content = [
  { type: "text", text: "Before" },
  unknown,
  { type: "image", mimeType: "image/png", data: "AQ==" },
  { type: "text", text: "After" },
];
const message = { messageId: "note", content, _meta: { source: "test" } };
const child = () =>
  update("subagent_update", {
    sessionId: "worker",
    state: { state: "running" },
    capabilities: { cancel: {} },
  });
const tool = (content: object) => ({ type: "content", content });
const ask = (
  id: string,
  subject: object | undefined,
  options: (typeof deny)[],
) =>
  send({
    id,
    method: "session/request_permission",
    params: { sessionId: "root", title: "Review", subject, options },
  });
const custom = { optionId: "later", name: "Later", kind: "_example/later" };
const deny = { optionId: "no", name: "Deny", kind: "reject_once" };
const bypass = {
  optionId: "exit-plan-bypass",
  name: "Bypass",
  kind: "allow_always",
};
let pending;
const declined = new Set();

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (scenario === "stable") {
    if (method === "initialize") {
      send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
    } else if (method === "session/new") {
      send({ id, result: { sessionId: "root" } });
    } else if (method === "session/prompt") {
      pending = id;
      for (const [key, options] of [
        ["blocked", [bypass]],
        ["ambiguous", [deny, { ...deny, name: "Allow", kind: "allow_once" }]],
      ]) {
        send({
          id: key,
          method: "session/request_permission",
          params: { sessionId: "root", toolCall: { toolCallId: key }, options },
        });
      }
    } else if (id === "blocked" || id === "ambiguous") {
      assert.deepEqual(result.outcome, { outcome: "cancelled" });
      declined.add(id);
      if (declined.size === 2)
        send({ id: pending, result: { stopReason: "end_turn" } });
    }
  } else if (method === "initialize") {
    assert.equal(params.protocolVersion, 2);
    send({
      id,
      result: {
        protocolVersion: 2,
        info: { name: "extensions", version: "1" },
        capabilities: { session: { options: {}, prompt: {} } },
      },
    });
  } else if (method === "session/new") {
    const configOptions =
      scenario === "config"
        ? config(false)
        : scenario === "mode"
          ? [extra("mode")]
          : [];
    send({ id, result: { sessionId: "root", configOptions } });
  } else if (method === "session/resume") {
    assert.equal(params.sessionId, "root");
    update("agent_message", message);
    child();
    update("agent_message", message, "worker");
    update("replay_complete", {});
    send({ id, result: { configOptions: [] } });
  } else if (method === "session/set_config_option") {
    assert.deepEqual(params, {
      sessionId: "root",
      configId: "fast",
      type: "boolean",
      value: false,
    });
    send({ id, result: { configOptions: config(params.value) } });
  } else if (method === "session/prompt") {
    assert.equal(params.sessionId, "root");
    send({ id, result: { messageId: "user" } });
    if (scenario === "config") {
      update("config_option_update", { configOptions: config(true) });
      update(
        "config_option_update",
        { configOptions: [extra("mode")] },
        "foreign",
      );
      child();
      update(
        "config_option_update",
        { configOptions: [extra("mode"), ...config(false)] },
        "worker",
      );
    } else if (scenario === "live-mode") {
      update("config_option_update", { configOptions: [extra("mode")] });
    } else if (scenario === "messages") {
      update("agent_message", message);
      update("agent_message_chunk", { messageId: "note", content: unknown });
      update("agent_message", { messageId: "note", content: null });
    } else if (scenario === "work") {
      update("tool_call_update", {
        toolCallId: "build",
        content: content.map(tool),
        _meta: { step: 1 },
      });
      update("tool_call_content_chunk", {
        toolCallId: "build",
        content: tool({ type: "future_block" }),
      });
      update("tool_call_update", {
        toolCallId: "change",
        content: [
          {
            type: "diff",
            changes: [{ operation: "_example/refactor", path: "opaque data" }],
            patch: { format: "git_patch", text: "visible patch" },
          },
        ],
      });
    } else if (scenario === "suggestions") {
      update("prompt_suggestions_update", {
        suggestions: [
          { prompt: [unknown] },
          { prompt: [{ type: "skill", name: "unsupported" }] },
          { prompt: content },
        ],
      });
    } else if (scenario === "activity") {
      update("session_message", message);
      update("session_message_chunk", { messageId: "note", content: unknown });
      update("compaction_update", {
        compactionId: "history",
        summary: content,
        _meta: message._meta,
      });
      update("compaction_summary_chunk", {
        compactionId: "history",
        content: unknown,
      });
    } else if (scenario === "permission") {
      ask("mixed", undefined, [custom, deny]);
      continue;
    } else if (scenario === "plans") {
      const plan = (fields: object) =>
        update("plan_update", {
          plan: { planId: "steps", ...fields },
          _meta: message._meta,
        });
      plan({ type: "markdown", content: "First" });
      plan({ type: "_example/list", data: "opaque data" });
      plan({
        type: "items",
        entries: [{ content: "Later", priority: "future", status: "queued" }],
      });
      child();
      update(
        "plan_update",
        { plan: { planId: "steps", type: "future" } },
        "worker",
      );
      update("plan_removed", { planId: "steps" }, "worker");
    }
    update("state_update", { state: "idle", stopReason: "end_turn" });
  } else if (id === "mixed") {
    assert.deepEqual(result.outcome, { outcome: "selected", optionId: "no" });
    ask("opaque", unknown, [deny]);
  } else if (id === "opaque") {
    assert.deepEqual(result.outcome, { outcome: "cancelled" });
    ask("empty", undefined, [custom]);
  } else if (id === "empty") {
    assert.deepEqual(result.outcome, { outcome: "cancelled" });
    ask("duplicate", undefined, [{ ...custom, optionId: deny.optionId }, deny]);
  } else if (id === "duplicate") {
    assert.deepEqual(result.outcome, { outcome: "cancelled" });
    ask("bypass", undefined, [custom, bypass]);
  } else if (id === "bypass") {
    assert.deepEqual(result.outcome, { outcome: "cancelled" });
    update("state_update", { state: "idle", stopReason: "end_turn" });
  }
}

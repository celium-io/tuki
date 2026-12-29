// Scripted ACP peer for the socket tests. No credentials or network required.
import assert from "node:assert/strict";
import { createInterface } from "node:readline";

assert.ok(
  !process.env.TUKI_TOKEN &&
    !process.env.TUKI_MCP_URL &&
    !process.env.TUKI_CODEX_COMMAND,
);

const send = (message: object) =>
  console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
const reply = (id: string | number, result: unknown) => send({ id, result });
const update = (update: object) =>
  send({ method: "session/update", params: { sessionId, update } });
const say = (text: string) =>
  update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });
const mode = {
  id: "mode",
  name: "Mode",
  type: "select",
  currentValue: "auto",
  options: ["default", "auto", "bypassPermissions"].map((value) => ({
    value,
    name: value,
  })),
};
const configOptions = [mode];

if (process.argv[2] === "--unsafe-only") {
  mode.currentValue = "bypassPermissions";
  mode.options = [{ value: "bypassPermissions", name: "Unrestricted" }];
}
const scenario = process.argv[2];
if (scenario === "--refuse-change" || scenario === "--mismatch")
  mode.currentValue = "default";
let sessionId: string | undefined, promptId: string | number | undefined;
const resumeOnly = process.argv[2] === "--resume-only";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (method === "initialize") {
    reply(id, {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: !resumeOnly,
        sessionCapabilities: resumeOnly ? { resume: {} } : {},
        promptCapabilities: { image: true },
        mcpCapabilities: { http: true },
      },
    });
  } else if (
    method === "session/new" ||
    method === "session/load" ||
    method === "session/resume"
  ) {
    if (resumeOnly) assert.equal(method, "session/resume");
    else if (process.argv[2] && !process.argv[2].startsWith("--"))
      assert.equal(params.cwd, process.argv[2]);
    if (params.sessionId === "missing") {
      send({ id, error: { code: -32002, message: "Session not found" } });
      continue;
    }
    if (params.mcpServers?.length) {
      // The server mints a fresh token for each thread connection.
      const [server] = params.mcpServers;
      assert.equal(params.mcpServers.length, 1);
      assert.deepEqual(
        { ...server, headers: undefined },
        {
          type: "http",
          name: "tuki",
          url: "http://127.0.0.1:4321/mcp",
          headers: undefined,
        },
      );
      assert.equal(server.headers.length, 1);
      assert.equal(server.headers[0].name, "Authorization");
      assert.match(server.headers[0].value, /^Bearer [0-9a-f]{64}$/);
    }
    sessionId = params.sessionId ?? "new-session";
    if (method === "session/load") say("replayed");
    if (resumeOnly)
      update({
        sessionUpdate: "available_commands_update",
        availableCommands: [
          {
            name: "review",
            description: "Review changes",
            input: { hint: "branch" },
          },
        ],
      });
    reply(id, { sessionId, configOptions });
  } else if (method === "session/set_config_option") {
    assert.equal(params.configId, "mode");
    if (scenario === "--refuse-change" && params.value === "default") {
      send({ id, error: { code: -32000, message: "Refused mode" } });
      continue;
    }
    if (
      scenario !== "--ignore-mode" &&
      !(scenario === "--mismatch" && params.value === "default")
    )
      mode.currentValue = params.value;
    reply(id, { configOptions });
  } else if (method === "session/prompt") {
    assert.ok(sessionId);
    promptId = id;
    if (params.prompt[0]?.text === "mode changed") {
      mode.currentValue = "bypassPermissions";
      update({ sessionUpdate: "config_option_update", configOptions });
      continue;
    }
    if (
      params.prompt.some((block: { type: string }) => block.type === "image")
    ) {
      say(params.prompt.at(-1).mimeType);
      update({
        sessionUpdate: "usage_update",
        used: 120,
        size: 8000,
        cost: { amount: 0.25, currency: "USD" },
      });
      update({
        sessionUpdate: "token_usage",
        usage: { totalTokens: 50, inputTokens: 30, outputTokens: 20 },
      });
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    update({
      sessionUpdate: "plan",
      entries: [{ content: "Check", priority: "high", status: "in_progress" }],
    });
    update({
      sessionUpdate: "tool_call",
      toolCallId: "t",
      title: "Inspect",
      rawInput: { path: "a.txt" },
    });
    send({
      id: "permission",
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { toolCallId: "t" },
        options: [
          { optionId: "yes", name: "Allow", kind: "allow_once" },
          {
            optionId: "exit-plan-bypass",
            name: "Bypass permissions",
            kind: "allow_always",
          },
          { optionId: "no", name: "Deny", kind: "reject_once" },
        ],
      },
    });
  } else if (method === "session/cancel") {
    // A provider can finish normally just as the user's stop reaches it.
    assert.ok(promptId !== undefined);
    reply(promptId, { stopReason: "end_turn" });
  } else if (id === "permission" && result?.outcome.outcome === "selected") {
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "t",
      status: "completed",
    });
    say(result.outcome.optionId);
    assert.ok(promptId !== undefined);
    reply(promptId, { stopReason: "end_turn" });
  } else if (id === "permission") {
    assert.equal(result.outcome.outcome, "cancelled");
  }
}

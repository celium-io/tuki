import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { join } from "node:path";

const send = (message: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
const sessionId = "display";
const update = (update: object) =>
  send({ method: "session/update", params: { sessionId, update } });
const command = "echo Hello";
const delegation = process.env.TUKI_TEST_DELEGATION === "1";
function mcp(id: string, method: string, params: object = {}) {
  send({
    method: "mcp/message",
    id,
    params: {
      serverId: "tuki",
      requestId: id,
      method,
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
        ...params,
      },
    },
  });
}
const tasks = [{ title: "Review levels", task: "Check the first wave." }];
function requestTask(partial: boolean) {
  const toolCallId = partial ? "partial" : "named";
  send({
    method: "session/request_permission",
    id: toolCallId,
    params: {
      sessionId,
      title: "Run MCP tool?",
      description: 'Allow the tuki MCP server to run tool "delegate_tasks"?',
      subject: {
        type: "tool_call",
        toolCall: {
          toolCallId,
          kind: "execute",
          ...(!partial && { name: "mcp__tuki__delegate_tasks", rawInput: { tasks } }),
        },
      },
      options: [
        { kind: "allow_once", optionId: "once", name: "Allow once" },
        { kind: "reject_once", optionId: "no", name: "Deny" },
      ],
    },
  });
}
function reviewTools(cwd: string) {
  const path = join(cwd, "src", "guide.md");
  const quoted = JSON.stringify(path);
  return [
    {
      toolCallId: "run",
      kind: "execute",
      title: "Run check",
      rawInput: { command },
      content: [{ type: "terminal", terminalId: "term" }],
    },
    {
      toolCallId: "edit",
      kind: "edit",
      title: "Update guide",
      rawInput: { path: "guide.md" },
      content: [
        {
          type: "diff",
          changes: [{ operation: "modify", path }],
          patch: {
            format: "git_patch",
            text:
              `diff --git ${quoted} ${quoted}\n--- ${quoted}\n+++ ${quoted}\n` +
              "@@ -1 +1 @@\n-old\n+new\n".repeat(100),
          },
        },
      ],
    },
    {
      toolCallId: "plan",
      kind: "switch_mode",
      title: "Review plan",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: "# Next steps\n1. Review\n2. Test\n\nCheck **both** devices.",
          },
        },
      ],
    },
    {
      toolCallId: "preview",
      kind: "other",
      name: "mcp__tuki__html_preview",
      title: "tuki: html_preview",
      rawInput: { title: "Build report", html: '<h1 id="count">32 checks</h1>' },
    },
    {
      toolCallId: "other",
      name: "mcp__sample__publish",
      title: "sample: publish",
      rawInput: { command: "post", destination: "example.org", options: { public: true } },
    },
  ];
}
type ReviewTools = ReturnType<typeof reviewTools>;
let tools: ReviewTools | undefined;
let index = 0;
function ask(requests: ReviewTools) {
  const toolCall = requests[index]!;
  if (index === 2)
    update({
      sessionUpdate: "tool_call_update",
      ...toolCall,
      status: "pending",
      rawInput: { plan: "# Next steps\n1. Review\n2. Test\n\nCheck **both** devices." },
    });
  send({
    method: "session/request_permission",
    id: toolCall.toolCallId,
    params: {
      sessionId,
      title: toolCall.toolCallId === "other" ? "Review action" : toolCall.title,
      subject: { type: "tool_call", toolCall },
      options: [
        { kind: "allow_once", optionId: "once", name: "Allow once" },
        ...(index === 1
          ? [
              {
                kind: "allow_always",
                optionId: "always",
                name: "Always allow changes in this project",
              },
            ]
          : []),
        {
          kind: "reject_once",
          optionId: "no",
          name: index === 2 ? "No, keep planning" : "Deny",
        },
      ],
    },
  });
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, result, params } = JSON.parse(line);
  if (method === "initialize")
    send({
      id,
      result: {
        protocolVersion: 2,
        info: { name: "display", version: "1" },
        capabilities: { session: { prompt: {}, ...(delegation && { mcp: { acp: {} } }) } },
      },
    });
  else if (method === "session/new") {
    tools = reviewTools(params.cwd);
    send({ id, result: { sessionId } });
    if (delegation) mcp("discover", "tools/list");
  } else if (id === "discover") {
    assert.ok(result.result.tools.some((tool: { name: string }) => tool.name === "delegate_tasks"));
  } else if (method === "session/prompt") {
    assert.ok(tools, "Expected session/new before a prompt");
    send({ id, result: { messageId: "first" } });
    if (delegation) requestTask(true);
    else ask(tools);
  } else if (id === "partial") {
    assert.deepEqual(result.outcome, { outcome: "selected", optionId: "once" });
    mcp("launch", "tools/call", { name: "delegate_tasks", arguments: { tasks } });
  } else if (id === "launch") {
    assert.equal(result.result.isError, true);
    assert.match(result.result.content[0].text, /workspace tools/i);
    requestTask(false);
  } else if (id === "named") {
    assert.deepEqual(result.outcome, { outcome: "selected", optionId: "no" });
    update({
      sessionUpdate: "agent_message_chunk",
      messageId: "decision",
      content: { type: "text", text: "Helper request declined." },
    });
    update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" });
  } else if (!method) {
    assert.ok(tools, "Expected session/new before an approval reply");
    assert.equal(id, tools[index]!.toolCallId);
    assert.deepEqual(result.outcome, {
      outcome: "selected",
      optionId: index === 2 ? "no" : "once",
    });
    if (index === 0) {
      for (const name of ["river", "forest"]) {
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: name,
          kind: "execute",
          title: "echo " + name,
          status: "completed",
        });
      }
      update({
        sessionUpdate: "terminal_update",
        terminalId: "term",
        command,
        output: { data: "SGVsbG8K" },
        exitStatus: { exitCode: 0 },
      });
    }
    if (index < 2)
      update({
        sessionUpdate: "tool_call_update",
        ...tools[index],
        status: index === 0 ? "in_progress" : "completed",
      });
    // Split the paragraph break across the patch approval on the same message.
    if (index < 2)
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "progress",
        content: {
          type: "text",
          text:
            index === 0
              ? "I’ll review the results before updating the guide.\n"
              : "\nThe next step is",
        },
      });
    if (index === 1)
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "run",
        status: "failed",
      });
    if (index === 2)
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "plan",
        status: "failed",
        content: [
          { type: "content", content: { type: "text", text: "Internal rejection details" } },
        ],
      });
    if (++index < tools.length) ask(tools);
    else
      update({
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "cancelled",
      });
  } else if (id != null) send({ id, error: { code: -32601, message: "Unexpected request" } });
}

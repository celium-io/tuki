import assert from "node:assert/strict";
import { createInterface } from "node:readline";

const send = (message: object) =>
  console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
const sessionId = "display";
const update = (update: object) =>
  send({ method: "session/update", params: { sessionId, update } });
const command = "echo Hello";
const tools = [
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
        changes: [{ operation: "modify", path: "/project/guide.md" }],
        patch: {
          format: "git_patch",
          text: "@@ -1 +1 @@\n-old\n+new\n".repeat(100),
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
        content: { type: "text", text: "# Next steps\n1. Review\n2. Test" },
      },
    ],
  },
];
let index = 0;
function ask() {
  const toolCall = tools[index]!;
  send({
    method: "session/request_permission",
    id: toolCall.toolCallId,
    params: {
      sessionId,
      title: toolCall.title,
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
  const { id, method, result } = JSON.parse(line);
  if (method === "initialize")
    send({
      id,
      result: {
        protocolVersion: 2,
        info: { name: "display", version: "1" },
        capabilities: { session: { prompt: {} } },
      },
    });
  else if (method === "session/new") send({ id, result: { sessionId } });
  else if (method === "session/prompt") {
    send({ id, result: { messageId: "first" } });
    ask();
  } else if (!method) {
    assert.equal(id, tools[index]!.toolCallId);
    assert.deepEqual(result.outcome, {
      outcome: "selected",
      optionId: index === 2 ? "no" : "once",
    });
    if (index === 0)
      update({
        sessionUpdate: "terminal_update",
        terminalId: "term",
        command,
        output: { data: "SGVsbG8K" },
        exitStatus: { exitCode: 0 },
      });
    if (index < 2)
      update({
        sessionUpdate: "tool_call_update",
        ...tools[index],
        status: index === 0 ? "in_progress" : "completed",
      });
    if (index === 1)
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "run",
        status: "failed",
      });
    if (++index < tools.length) ask();
    else
      update({
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "cancelled",
      });
  } else if (id != null)
    send({ id, error: { code: -32601, message: "Unexpected request" } });
}

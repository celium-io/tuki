// Record actual ACP requests across process restarts, including lost replies.
import { join } from "node:path";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
const log = process.argv[2] ?? process.env.TUKI_TEST_RECEIPTS;
assert.ok(log, "Missing prompt receipt path");
// Test-controlled barriers, so queue edits cannot race a fast adapter reply.
async function waitForRelease(method: string) {
  const signal = AbortSignal.timeout(15000);
  while (existsSync(log + "." + method)) await wait(10, undefined, { signal });
}
const send = (message: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
const update = (update: object, sessionId = "root") =>
  send({ method: "session/update", params: { sessionId, update } });
const models = (currentValue: string) => [
  {
    configId: "model",
    name: "Model",
    type: "select",
    currentValue,
    options: [
      { name: "Basic", value: "basic" },
      { name: "Plus", value: "plus" },
    ],
  },
];
let version;
let sidePrompt: unknown;
let profiledPrompt: number | string | undefined;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  const reply = (result: unknown) => send({ id, result });
  if (method === "initialize") {
    version = params.protocolVersion;
    if (existsSync(log + ".v1")) {
      if (version === 1)
        appendFileSync(log + ".init", JSON.stringify(params.clientCapabilities.session) + "\n");
      reply({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { embeddedContext: !existsSync(log + ".no-resources") },
          sessionCapabilities: { fork: {}, list: {} },
        },
      });
      continue;
    }
    if (existsSync(log) && readFileSync(log, "utf8").includes("downgrade")) {
      reply({
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      });
      continue;
    }
    assert.equal(version, 2);
    assert.deepEqual(params.capabilities.session.rewind, {});
    reply({
      protocolVersion: 2,
      info: { name: "prompt", version: "1" },
      capabilities: {
        session: { prompt: { image: {} }, status: {}, fork: {} },
      },
    });
  } else if (method === "session/new" && existsSync(log + ".models")) {
    reply({ sessionId: "root", configOptions: models("basic") });
  } else if (method === "session/set_config_option" && existsSync(log + ".models")) {
    appendFileSync(log + ".settings", JSON.stringify(params) + "\n");
    await waitForRelease("settings-hold");
    reply({ configOptions: models(params.value) });
  } else if (method === "session/new") reply({ sessionId: "root" });
  else if (method === "session/list") {
    if (existsSync(log + ".remote")) update({ sessionUpdate: "session_rewound", cursorId: "c" });
    reply({
      sessions: [{ sessionId: "other", cwd: params.cwd, title: "Other session" }],
    });
  } else if (method === "session/status") {
    assert.equal(params.sessionId, "other");
    reply({ status: "open", state: { state: "idle", stopReason: "end_turn" } });
  } else if (method === "session/cancel") {
    await waitForRelease("cancel");
    assert.equal(params.sessionId, "root");
    update({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "cancelled",
    });
  } else if (method === "session/load" || method === "session/resume") {
    await waitForRelease("resume");
    if (params.sessionId === "other") {
      assert.equal(method, version === 1 ? "session/load" : "session/resume");
      if (version === 2 && !params.replayFrom) {
        reply({});
        continue;
      }
      if (version === 2) assert.deepEqual(params.replayFrom, { type: "start" });
      const cursor = {
        sessionUpdate: "cursor_update",
        cursorId: "c",
        anchor: { type: "agent_message", messageId: "c", position: "after" },
        capabilities: { rewind: {}, fork: {} },
      };
      for (const [messageId, text] of [
        ["c", "Saved answer"],
        ["later", "Later answer"],
      ])
        update(
          version === 1
            ? {
                sessionUpdate: "agent_message_chunk",
                messageId,
                content: { type: "text", text },
              }
            : {
                sessionUpdate: "agent_message",
                messageId,
                content: [{ type: "text", text }],
              },
          "other",
        );
      update(cursor, "other");
      update(
        {
          ...cursor,
          cursorId: "missing",
          anchor: { ...cursor.anchor, messageId: "absent" },
        },
        "other",
      );
      update({ sessionUpdate: "session_rewound", cursorId: "c" }, "other");
      if (version === 2) update({ sessionUpdate: "replay_complete" }, "other");
      reply({});
      // A patch for another cursor cannot inherit an imported anchor.
      update(
        {
          sessionUpdate: "cursor_update",
          cursorId: "patch",
          capabilities: { rewind: {}, fork: {} },
        },
        "other",
      );
      update(
        {
          ...cursor,
          cursorId: "live",
          anchor: { ...cursor.anchor, messageId: "later" },
        },
        "other",
      );
      continue;
    }
    reply({});
    if (existsSync(log) && readFileSync(log, "utf8").includes("uncertain")) {
      update({
        sessionUpdate: "cursor_update",
        cursorId: "c",
        capabilities: { rewind: {} },
        anchor: {
          type: "user_message",
          messageId: "user-1",
          position: "after",
        },
      });
    }
  } else if (method === "session/fork") {
    appendFileSync(log + ".forks", JSON.stringify(params) + "\n");
    reply({ sessionId: "branch" });
  } else if (method === "session/rewind") {
    appendFileSync(log + ".rewinds", JSON.stringify({ version, params }) + "\n");
    await waitForRelease("rewind");
    if (existsSync(log + ".deny")) {
      send({
        id,
        error: { code: -32602, message: "private rewind rejection" },
      });
      continue;
    }
    if (existsSync(log + ".conflicting-anchor"))
      update({
        sessionUpdate: "cursor_update",
        cursorId: params.cursorId,
        capabilities: { rewind: {} },
        anchor: { type: "user_message", messageId: "request-1", position: "after" },
      });
    const event = {
      sessionUpdate: "session_rewound",
      cursorId: existsSync(log + ".mismatch") ? "later" : params.cursorId,
    };
    if (existsSync(log + ".wrong-owner"))
      send({
        method: "session/update",
        params: { sessionId: "other", update: event },
      });
    else if (existsSync(log + ".late")) {
      reply({});
      update(event);
      continue;
    } else if (!existsSync(log + ".missing")) update(event, params.sessionId);
    if (existsSync(log + ".receipt")) {
      appendFileSync(log + ".updated", JSON.stringify(event) + "\n");
      await waitForRelease("receipt");
      if (existsSync(log + ".drop-reply")) process.exit(0);
    }
    reply({});
  } else if (id === "review-command") {
    assert.deepEqual(result.outcome, { outcome: "selected", optionId: "deny" });
    update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" });
  } else if (id === "profile-permission") {
    assert.deepEqual(result.outcome, { outcome: "selected", optionId: "yes" });
    await waitForRelease("tool-result");
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "private-neighbor",
      status: "failed",
    });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "private-tool",
      status: "completed",
      rawOutput: "private result",
    });
    if (version === 1) send({ id: profiledPrompt, result: { stopReason: "end_turn" } });
    else
      update({
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "end_turn",
      });
  } else if (method === "session/prompt") {
    appendFileSync(log, JSON.stringify(params) + "\n");
    await waitForRelease("prompt");
    const requests: { idempotencyKey?: string }[] = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const n = requests.length;
    if (existsSync(log + ".points")) {
      const messageId = "request-" + n;
      reply({ messageId });
      if (n === 3)
        update({
          sessionUpdate: "user_message",
          messageId,
          content: [{ type: "text", text: "Normalized without attachments" }],
        });
      update({
        sessionUpdate: "cursor_update",
        cursorId: "before-" + n,
        capabilities: existsSync(log + ".fork-only") ? { fork: {} } : { fork: {}, rewind: {} },
        anchor: { type: "user_message", messageId, position: "before" },
      });
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "answer-" + n,
        content: { type: "text", text: "Reply " + n },
      });
      update({
        sessionUpdate: "cursor_update",
        cursorId: "after-" + n,
        capabilities: { fork: {} },
        anchor: {
          type: "agent_message",
          messageId: "answer-" + n,
          position: "after",
        },
      });
      update({
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "end_turn",
      });
      continue;
    }
    const text = params.prompt.findLast((block: { type: string }) => block.type === "text").text;
    const firstQuestion = text.includes("Side question:\nExplain the result");
    if (firstQuestion || (sidePrompt && text === "Explain the next step")) {
      if (firstQuestion) sidePrompt = params.prompt;
      reply({ messageId: firstQuestion ? "side-echo" : "side-followup" });
      update({ sessionUpdate: "user_message", messageId: "side-echo", content: sidePrompt });
      update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" });
      continue;
    }
    if (text.startsWith("review-command ")) {
      reply({ messageId: "review" });
      const command = text.endsWith("long") ? "x".repeat(34000) : "\u200b";
      const subject = text.endsWith("direct")
        ? { type: "command", command, cwd: process.cwd() }
        : {
            type: "tool_call",
            toolCall: {
              toolCallId: "check",
              kind: "execute",
              rawInput: { command, description: "Run checks" },
            },
          };
      send({
        id: "review-command",
        method: "session/request_permission",
        params: {
          sessionId: "root",
          title: "Review",
          description: "Check output",
          subject,
          options: [
            { optionId: "once", name: "Allow", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
        },
      });
      continue;
    }
    if (text.startsWith("quota ") && n === 1) {
      const error = {
        code: -32003,
        message: "private quota detail",
        data: {
          resetsAt:
            text === "quota unknown"
              ? "invalid"
              : new Date(Date.now() + (text === "quota switch" ? 60000 : 3500)).toISOString(),
        },
      };
      if (text === "quota started") {
        reply({ messageId: "user-1" });
        update({
          sessionUpdate: "state_update",
          state: "idle",
          stopReason: "error",
          error,
        });
      } else send({ id, error });
      continue;
    }
    if (text === "Update survey" && version === 2) {
      reply({ messageId: "survey-turn" });
      for (const kind of ["execute", "edit"]) {
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: kind,
          kind,
          title: "Survey " + kind,
          status: "in_progress",
        });
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: kind,
          status: "completed",
        });
      }
      update({
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "end_turn",
      });
      continue;
    }
    if (text === "Compare survey") {
      update({ sessionUpdate: "session_info_update", title: "Review `map.txt`" });
      const unchanged = "Unchanged survey line\n".repeat(1800);
      const newText = "River\nLake\n" + unchanged;
      update({
        sessionUpdate: "tool_call",
        toolCallId: "survey",
        kind: "edit",
        status: "completed",
        title: "Edit survey",
        rawInput: { content: newText },
        content: [
          {
            type: "diff",
            path: join(process.cwd(), "map.txt"),
            oldText: "River\nPond\n" + unchanged,
            newText,
          },
        ],
      });
      reply({ stopReason: "end_turn" });
      continue;
    }
    if (text === "profile tool") {
      if (version === 2) reply({ messageId: "user-1" });
      else profiledPrompt = id;
      if (version === 2) {
        for (const status of ["in_progress", null])
          update({ sessionUpdate: "compaction_update", compactionId: "brief", status });
      }
      const toolCall = { toolCallId: "private-tool" };
      const sessionUpdate = version === 1 ? "tool_call" : "tool_call_update";
      update({
        sessionUpdate,
        ...toolCall,
        ...(version === 1 ? { kind: "execute" } : {}),
        title: "Run checks\nprivate notes",
        status: "in_progress",
        rawInput: { command: "private input" },
      });
      update({
        sessionUpdate: "tool_call_update",
        ...toolCall,
        kind: "execute",
        rawOutput: "private progress",
      });
      update({
        sessionUpdate,
        toolCallId: "private-neighbor",
        kind: "read",
        title: "Read guide",
        status: "in_progress",
      });
      await waitForRelease("tool-permission");
      send({
        id: "profile-permission",
        method: "session/request_permission",
        params: {
          sessionId: "root",
          ...(version === 1
            ? { toolCall }
            : { title: "Review", subject: { type: "tool_call", toolCall } }),
          options: [{ optionId: "yes", name: "Allow once", kind: "allow_once" }],
        },
      });
      continue;
    }
    if (text === "checkpoint") {
      if (version === 2) reply({ messageId: "user-1" });
      if (existsSync(log + ".rewind-tool"))
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: "check",
          kind: "execute",
          title: "Check files",
          status: "completed",
        });
      const sharedId = existsSync(log + ".shared-id");
      if (sharedId)
        update({
          sessionUpdate: "agent_thought_chunk",
          messageId: "c",
          content: { type: "text", text: "Earlier thought" },
        });
      for (const [cursorId, content] of [
        ["c", "Saved answer"],
        ["later", "Later answer"],
      ]) {
        update({
          sessionUpdate: "agent_message_chunk",
          messageId: cursorId,
          content: { type: "text", text: content },
        });
        update({
          sessionUpdate: "cursor_update",
          cursorId,
          capabilities: existsSync(log + ".fork-only") ? { fork: {} } : { fork: {}, rewind: {} },
          anchor: {
            type: "agent_message",
            messageId: cursorId,
            position: existsSync(log + ".before") ? "before" : "after",
          },
        });
      }
      if (existsSync(log + ".child")) {
        update({
          sessionUpdate: "subagent_update",
          sessionId: "worker",
          title: "Worker",
          state: { state: "running" },
        });
        // Anchor it to a message in the main thread, so a leak shows there.
        update(
          {
            sessionUpdate: "cursor_update",
            cursorId: "worker-point",
            capabilities: { fork: {}, rewind: {} },
            anchor: { type: "agent_message", messageId: "later", position: "after" },
          },
          "worker",
        );
        update({ sessionUpdate: "session_rewound", cursorId: "c" }, "worker");
        update(
          {
            sessionUpdate: "agent_message_chunk",
            messageId: "worker-answer",
            content: { type: "text", text: "Worker answer" },
          },
          "worker",
        );
      }
      if (sharedId)
        update({
          sessionUpdate: "plan_update",
          plan: { planId: "steps", type: "markdown", content: "Current plan" },
        });
      if (version === 1) {
        update({
          sessionUpdate: "cursor_update",
          cursorId: "c",
          _meta: { patched: true },
        });
        if (existsSync(log + ".unsolicited"))
          update({ sessionUpdate: "session_rewound", cursorId: "c" });
        reply({ stopReason: "end_turn" });
      } else
        update({
          sessionUpdate: "state_update",
          state: "idle",
          stopReason: "end_turn",
        });
      continue;
    }
    if (["lose", "downgrade", "retry"].includes(text) && n === 1) process.exit(0);
    if (text === "uncertain") process.exit(0);
    if (text === "reject") {
      send({
        id,
        error: { code: -32602, message: "private rejection detail" },
      });
      continue;
    }
    if (text === "malformed") {
      reply({});
      continue;
    }
    const original = requests.findIndex((p) => p.idempotencyKey === params.idempotencyKey);
    if (text === "cancel before receipt") {
      // Keep the request pending, but keep reading so session/cancel can arrive.
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "partial",
        content: { type: "text", text: "Already working" },
      });
      continue;
    }
    if (text === "early") {
      update({
        sessionUpdate: "user_message",
        messageId: "user-1",
        content: [{ type: "text", text: "early" }],
        _meta: { echoed: true },
      });
      update({
        sessionUpdate: "user_message_chunk",
        messageId: "user-1",
        content: { type: "text", text: "early" },
      });
      update({
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "end_turn",
      });
      // A later visible event proves the client processed the preceding messages.
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "barrier",
        content: { type: "text", text: "Before receipt" },
      });
      await waitForRelease("receipt");
      reply({ messageId: "user-1" });
      continue;
    }
    if (version === 1) {
      reply({ stopReason: "end_turn" });
      continue;
    }
    reply({
      messageId:
        text === "credential-id"
          ? "tuki_secret_01234567-89ab-cdef-0123-456789abcdef"
          : "user-" + (original + 1),
    });
    if (text === "Suggest a route")
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "routes",
        content: { type: "text", text: "1. Follow the river\n2. Cross the bridge" },
      });
    if (text === "inspect") {
      update({ sessionUpdate: "state_update", state: "running" });
      continue;
    }
    if (text === "same")
      update({
        sessionUpdate: "user_message",
        messageId: "user-" + n,
        _meta: {
          sent: true,
          "tuki_secret_01234567-89ab-cdef-0123-456789abcdef": "discard",
        },
      });
    if (text === "lose") continue; // A deduplicated reply need not start a new turn.
    if (text === "same" && n === 2)
      update({
        sessionUpdate: "user_message",
        messageId: "user-1",
        content: [{ type: "text", text: "edited" }],
      });
    update({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "end_turn",
    });
  }
}

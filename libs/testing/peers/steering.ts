// An active v1 prompt stays open while the adapter receives another RPC.
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const mode = process.argv[2];
const v2 = mode?.startsWith("--v2");
const send = (message: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
let sessionId = "review";
let active: number | string | undefined;
let held: number | string | undefined;
let log: string;
function reportProgress(text: string) {
  send({
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        ...(v2 && { messageId: "review-reply" }),
        content: { type: "text", text: text + "\n\n" },
      },
    },
  });
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (id === "review-permission" && result) {
    appendFileSync(log!, JSON.stringify({ method: "permission", params: result }) + "\n");
    continue;
  }
  const reply = (result: unknown) => send({ id, result });
  if (method === "initialize") {
    const info = {
      name:
        mode === "--v2-claude"
          ? "@agentclientprotocol/claude-agent-acp"
          : "@agentclientprotocol/codex-acp",
      version:
        mode === "--old"
          ? "2.3.9"
          : mode === "--v2-claude"
            ? "0.120.1"
            : mode?.startsWith("--v2-codex")
              ? "2.18.0"
              : "2.4.0",
    };
    const _meta = { steering: { supported: !mode?.endsWith("-disabled") } };
    if (v2) {
      assert.equal(params.protocolVersion, 2);
      reply({
        protocolVersion: 2,
        info,
        capabilities: { session: { prompt: {} } },
        ...(mode === "--v2-codex-missing" ? {} : { _meta }),
      });
    } else {
      reply({
        protocolVersion: 1,
        agentInfo: info,
        agentCapabilities: { loadSession: true },
        _meta,
      });
    }
  } else if (method === "session/new" || method === "session/load") {
    log = join(params.cwd, "steering.jsonl");
    if (method === "session/load") sessionId = params.sessionId;
    reply({ sessionId });
  } else if (method === "session/prompt") {
    assert.equal(active, undefined);
    active = id;
    appendFileSync(log!, JSON.stringify({ method, params }) + "\n");
    if (v2) {
      reply({ messageId: params.idempotencyKey });
      send({
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "state_update", state: "running" },
        },
      });
    }
    reportProgress("Review in progress");
    if (v2) continue;
    if (mode?.startsWith("--v1-approval") && params.prompt[0].text === "Review tests")
      send({
        id: "review-permission",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "review-file", title: "Read details" },
          options: [
            { kind: "reject_once", optionId: "refuse", name: "Deny" },
            { kind: "allow_once", optionId: "once", name: "Allow" },
          ],
        },
      });
    if (held !== undefined) {
      // An old response can arrive after the queued prompt starts.
      send({ id: held, result: { outcome: "injected" } });
      held = undefined;
    }
  } else if (method === "_session/steering") {
    assert.notEqual(active, undefined);
    appendFileSync(log!, JSON.stringify({ method, params }) + "\n");
    const text = params.prompt[0].text;
    assert.deepEqual(params, {
      sessionId,
      prompt: [{ type: "text", text }],
      _meta: { steering: { idleBehavior: "promptRequired" } },
    });
    if (text === "refuse and finish") {
      const refusal = {
        jsonrpc: "2.0",
        id,
        result: { outcome: "promptRequired" },
      };
      const finish = {
        jsonrpc: "2.0",
        id: active,
        result: { stopReason: "end_turn" },
      };
      active = undefined;
      process.stdout.write(JSON.stringify(refusal) + "\n" + JSON.stringify(finish) + "\n");
    } else if (text === "reject") {
      reply({ outcome: "promptRequired", reason: "noRunningTurn" });
    } else if (text === "malformed") {
      reply({ text: "private adapter data" });
    } else if (text === "inject first" || text === "finish first") {
      const injection = { jsonrpc: "2.0", id, result: { outcome: "injected" } };
      const finish = v2
        ? {
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId,
              update: {
                sessionUpdate: "state_update",
                state: "idle",
                stopReason: "end_turn",
              },
            },
          }
        : {
            jsonrpc: "2.0",
            id: active,
            result: { stopReason: "end_turn" },
          };
      active = undefined;
      const pair = text === "inject first" ? [injection, finish] : [finish, injection];
      process.stdout.write(pair.map((message) => JSON.stringify(message)).join("\n") + "\n");
    } else if (text === "too late") {
      held = id;
      send({ id: active, result: { stopReason: "end_turn" } });
      active = undefined;
    } else if (text === "hold") {
      held = id;
    } else {
      reply({ outcome: "injected" });
      if (v2)
        send({
          method: "session/update",
          params: {
            sessionId,
            update: {
              sessionUpdate: "user_message_chunk",
              messageId: "steer-1",
              content: { type: "text", text },
            },
          },
        });
      if (v2) {
        for (const state of ["requires_action", "running"]) {
          send({
            method: "session/update",
            params: {
              sessionId,
              update: { sessionUpdate: "state_update", state },
            },
          });
        }
      }
      reportProgress("Review now covers " + text);
    }
  } else if (method === "session/cancel") {
    appendFileSync(log!, JSON.stringify({ method, params }) + "\n");
    if (v2) {
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "state_update",
            state: "idle",
            stopReason: "cancelled",
          },
        },
      });
    } else send({ id: active, result: { stopReason: "cancelled" } });
    active = undefined;
    if (held !== undefined) {
      send({ id: held, result: { outcome: "injected" } });
      held = undefined;
    }
  } else if (method === "session/close") {
    reply({});
  }
}

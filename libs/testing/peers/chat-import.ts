// A disposable ACP archive. Fail if the reader attempts live work.
import { createInterface } from "node:readline";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const send = (body: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...body }));
const readOnly = process.argv.includes("--read-only");
const preview = process.argv.includes("--preview");
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line);
  const reply = (result: object) => send({ id, result });
  if (method === "initialize") {
    if (preview) {
      reply({
        protocolVersion: 2,
        info: { name: "garden", version: "1" },
        capabilities: { session: { prompt: {} } },
      });
      continue;
    }
    reply({
      protocolVersion: 1,
      authMethods: [],
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { list: {} },
      },
      ...(readOnly && { _meta: { sessionRead: { supported: true } } }),
    });
    continue;
  }
  const { cwd, sessionId } = params;
  if (method === "session/list") {
    const offset = params.cursor ? Number(params.cursor) : 0;
    const sessions = Array.from({ length: 25 }, (_, i) => ({
      cwd,
      sessionId: "chat-" + (offset + i),
      title: "Garden " + (offset + i),
    }));
    reply({
      sessions: [...sessions, { cwd: join(cwd, "other"), sessionId: "outside" }, sessions[0]],
      ...(offset < 75 && { nextCursor: String(offset + 25) }),
    });
    continue;
  }
  if (preview) {
    assert.equal(method, "session/resume");
    assert.deepEqual(params.replayFrom, { type: "start" });
    const snapshot = (text: string) =>
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message",
            messageId: "answer",
            content: [{ type: "text", text }],
          },
        },
      });
    snapshot("Partial");
    snapshot("Recovered");
    for (const patch of [
      { messageId: "answer" },
      { messageId: "cleared", content: [{ type: "text", text: "Old" }] },
      { messageId: "cleared", content: null },
    ]) {
      send({
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "agent_message", ...patch },
        },
      });
    }
    reply({ configOptions: [], availableCommands: [] });
    send({
      method: "session/update",
      params: { sessionId, update: { sessionUpdate: "replay_complete" } },
    });
    continue;
  }
  assert.equal(method, readOnly ? "_session/read" : "session/load");
  assert.deepEqual(params.mcpServers ?? [], []);
  appendFileSync(join(cwd, "reads.txt"), sessionId + "\n");
  const update = (sessionUpdate: string, text: string, target = sessionId) =>
    send({
      method: "session/update",
      params: {
        sessionId: target,
        update: { sessionUpdate, content: { type: "text", text } },
      },
    });
  update("user_message_chunk", "Question " + sessionId);
  update("agent_thought_chunk", "Private thought");
  update("agent_message_chunk", "Other session", "other");
  update("agent_message_chunk", "Answer ");
  if (existsSync(join(cwd, "reject-import"))) {
    send({ id, error: { code: -32603, message: "Private adapter details" } });
    continue;
  }
  const deadline = Date.now() + 30_000;
  while (existsSync(join(cwd, "hold-import")) && Date.now() < deadline) await delay(20);
  update("agent_message_chunk", sessionId);
  if (sessionId === "chat-0") {
    update("agent_message_chunk", " tuki_sec");
    update("agent_message_chunk", "ret_00000000-0000-0000-0000-000000000000");
  }
  reply({});
}

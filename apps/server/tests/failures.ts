// Fail in one chosen way, so each conversation can show what to do next.
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
const log = process.argv[2] ?? process.env.FAILURES_LOG;
assert.ok(log, "Missing request log path");
const mode = () =>
  existsSync(log + ".mode") ? readFileSync(log + ".mode", "utf8") : "ok";
const send = (message: object) =>
  console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
const update = (update: object) =>
  send({ method: "session/update", params: { sessionId: "root", update } });
const chunk = (messageId: string, text: string) =>
  update({
    sessionUpdate: "agent_message_chunk",
    messageId,
    content: { type: "text", text },
  });
const answer = (text: string, version: number) =>
  update(
    version === 1
      ? {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        }
      : {
          sessionUpdate: "agent_message",
          messageId: crypto.randomUUID(),
          content: [{ type: "text", text }],
        },
  );
let version = 1;
let turn: number | string | undefined;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result: unknown) => send({ id, result });
  const fail = (code: number) =>
    send({
      id,
      error: {
        code,
        message: "private wording",
        data: { detail: "private data" },
      },
    });
  if (method === "initialize") {
    if (mode() === "incompatible") {
      reply({ protocolVersion: 99, capabilities: {} });
      continue;
    }
    if (mode() === "unsupported") {
      fail(-32022);
      continue;
    }
    version = existsSync(log + ".v2") ? 2 : 1;
    const authMethods = [{ id: "test", name: "Test account" }];
    if (version === 1)
      reply({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, auth: { status: {} } },
        authMethods,
      });
    else
      reply({
        protocolVersion: 2,
        info: { name: "failures", version: "1" },
        capabilities: { session: { prompt: {} }, auth: { status: {} } },
        authMethods: [
          { type: "agent", methodId: "test", name: "Test account" },
        ],
      });
  } else if (method === "authenticate" || method === "auth/login") {
    writeFileSync(log + ".mode", "ok");
    reply({});
  } else if (method === "auth/status") {
    reply({
      state: mode().startsWith("signin") ? "unauthenticated" : "authenticated",
      accounts: [],
    });
  } else if (
    ["session/new", "session/load", "session/resume"].includes(method)
  ) {
    if (mode() === "start") fail(-32603);
    else if (mode() === "signin") fail(-32000);
    else if (mode() === "exit") process.exit(3);
    else {
      // A real agent opens every connection in its default mode.
      const modes = existsSync(log + ".modes") && {
        currentModeId: "default",
        availableModes: [
          { id: "default", name: "Default" },
          { id: "acceptEdits", name: "Accept Edits" },
        ],
      };
      reply({
        ...(method === "session/new" && { sessionId: "root" }),
        ...(modes && { modes }),
      });
    }
  } else if (method === "session/set_mode") {
    reply({});
  } else if (method === "session/prompt") {
    appendFileSync(log, JSON.stringify(params) + "\n");
    if (existsSync(log + ".usage"))
      send({
        method: "quota/status_update",
        params: {
          pools: [
            {
              poolId: "work",
              label: "Work",
              meters: [{ meterId: "requests", usedPercent: 30 }],
            },
          ],
        },
      });
    if (mode() === "signin-prompt") fail(-32000);
    else if (mode() === "reject") fail(-32602);
    else if (mode() === "exit") process.exit(3);
    else if (mode() === "silent") turn = id;
    else if (mode() === "compact") {
      // Compacting sends the first answer again before the summary.
      const compacting = params.prompt[0].text === "/compact";
      chunk("first", "Earlier ");
      chunk("first", "answer");
      if (compacting) chunk("summary", "Compacted");
      reply({ stopReason: "end_turn" });
    } else {
      const messageId = crypto.randomUUID();
      if (version === 2) {
        reply({ messageId });
        update({ sessionUpdate: "state_update", state: "running" });
      }
      if (mode() === "signin-partial") {
        const path = join(dirname(log), "trail.txt");
        writeFileSync(path, "Lake", { flag: "wx" });
        update({
          sessionUpdate: "tool_call",
          toolCallId: "trail",
          kind: "edit",
          title: "Edit trail",
          status: "completed",
          content: [{ type: "diff", path, oldText: "", newText: "Lake" }],
        });
      }
      answer(mode() === "ok" ? "Answer" : "Partial answer", version);
      if (mode() === "partial" || mode() === "signin-partial") {
        const code = mode() === "signin-partial" ? -32000 : -32603;
        if (version === 1) fail(code);
        else
          update({
            sessionUpdate: "state_update",
            state: "idle",
            stopReason: "error",
            error: { code, message: "private wording" },
          });
      } else if (mode() === "crash") {
        // Let the partial answer cross the pipe before the process ends.
        setTimeout(() => process.exit(3), 100);
      } else if (mode() === "stuck") turn = id;
      else if (version === 1) reply({ stopReason: "end_turn" });
      else
        update({
          sessionUpdate: "state_update",
          state: "idle",
          stopReason: "end_turn",
        });
    }
  } else if (method === "session/cancel") {
    appendFileSync(
      log + ".cancel",
      JSON.stringify({ ignored: turn ?? null }) + "\n",
    );
  } else if (id !== undefined) fail(-32601);
}

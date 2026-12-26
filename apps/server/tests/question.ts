import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const version = Number(process.env.TUKI_TEST_QUESTIONS);
const send = (message: object) =>
  console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
const sessionId = "forms";
assert.ok("rawJSON" in JSON && typeof JSON.rawJSON === "function");
const form = {
  mode: "form",
  requestedSchema: {
    type: "object",
    properties: {
      batch: { type: "integer", default: JSON.rawJSON("9007199254740993") },
      count: { type: "integer", minimum: JSON.rawJSON("9007199254740993") },
      formats: {
        type: "array",
        items: { type: "string", enum: ["json", "text"] },
        minItems: 0,
      },
      extras: {
        type: "array",
        items: { type: "string", enum: ["log"] },
        minItems: 1,
      },
    },
    required: ["batch", "count", "formats"],
  },
};
const link = { mode: "url", url: "https://example.org/auth" };
const questions = [
  { message: "First report", ...form },
  { message: "Second report", ...form },
  { message: "Cancel report", ...form },
  { message: "Decline link", ...link, elicitationId: "declined" },
  { message: "Accept link", ...link, elicitationId: "accepted" },
];
let offered, trace, prompt;
let index = 0;
function ask() {
  send({
    id: "question-" + index,
    method: "elicitation/create",
    params: { sessionId, ...questions[index] },
  });
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    offered = params.protocolVersion;
    send({
      id,
      result:
        version === 2
          ? {
              protocolVersion: 2,
              info: { name: "questions", version: "1" },
              capabilities: { session: { prompt: {} } },
            }
          : { protocolVersion: 1, agentCapabilities: {} },
    });
  } else if (method === "session/new") {
    assert.equal(offered, version);
    trace = join(params.cwd, "answers.jsonl");
    send({ id, result: { sessionId } });
  } else if (method === "session/prompt") {
    prompt = id;
    if (version === 2) send({ id, result: { messageId: "report" } });
    ask();
  } else if (!method) {
    // Preserve the raw JSON tokens, including integers beyond Number.MAX_SAFE_INTEGER.
    assert.ok(trace);
    appendFileSync(trace, line + "\n");
    assert.equal(id, "question-" + index);
    if (++index < questions.length) ask();
    else if (version === 2)
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "state_update",
            state: "idle",
            stopReason: "end_turn",
          },
        },
      });
    else send({ id: prompt, result: { stopReason: "end_turn" } });
  } else if (id != null) {
    send({ id, error: { code: -32601, message: "Unexpected request" } });
  }
}

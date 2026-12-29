// Exercise the same suggestion through the WebSocket and both installed UI surfaces.
import assert from "node:assert/strict";
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";

const log = process.env.TUKI_TEST_SUGGESTIONS ?? process.argv[2];
assert.ok(log, "Missing suggestion trace path");
const v1 = existsSync(log + ".v1");
const send = (data: object) =>
  console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
const update = (sessionUpdate: string, fields: object) =>
  send({
    method: "session/update",
    params: { sessionId: "root", update: { sessionUpdate, ...fields } },
  });
const media = { image: {}, audio: {}, embeddedContext: {} };
const prompt = [
  { type: "text", text: "Review this" },
  { type: "image", mimeType: "image/png", data: "AQ==" },
  {
    type: "resource_link",
    name: "Notes",
    uri: "ref://notes",
    description: "Project notes",
  },
  {
    type: "resource",
    resource: { uri: "ref://text", mimeType: "text/csv", text: "Example" },
  },
  { type: "audio", mimeType: "audio/wav", data: "Ag==" },
  { type: "resource", resource: { uri: "ref://blob", blob: "Aw==" } },
  { type: "text", text: "Then summarize" },
];
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result: unknown) => send({ id, result });
  if (method === "initialize") {
    if (params.protocolVersion === (v1 ? 1 : 2)) {
      const caps = v1 ? params.clientCapabilities : params.capabilities;
      for (const key of Object.keys(media))
        assert.ok(caps.session.promptSuggestions[key]);
    }
    reply(
      v1
        ? {
            protocolVersion: 1,
            agentCapabilities: {
              sessionCapabilities: { resume: {} },
              promptCapabilities: {
                image: true,
                audio: true,
                embeddedContext: true,
              },
            },
          }
        : {
            protocolVersion: 2,
            info: { name: "suggestions", version: "1" },
            capabilities: { session: { prompt: { ...media, skill: {} } } },
          },
    );
  } else if (method === "session/new") {
    reply({
      sessionId: "root",
      availableCommands: v1
        ? undefined
        : [{ type: "skill", name: "review", description: "Review changes" }],
    });
  } else if (method === "session/resume") {
    if (!existsSync(log + ".hold")) reply({});
  } else if (method === "session/prompt") {
    assert.equal(params.sessionId, "root");
    appendFileSync(log, JSON.stringify(params) + "\n");
    if (existsSync(log + ".drop")) process.exit(0);
    if (!v1) {
      reply({ messageId: params.idempotencyKey });
      update("state_update", { state: "running" });
    }
    if (params.prompt[0]?.text === "subtitle") {
      update("prompt_suggestions_update", {
        suggestions: [
          {
            prompt: [
              {
                type: "text",
                text: "Regenerate demo.html with the new subtitle.",
              },
            ],
          },
        ],
      });
    }
    if (params.prompt[0]?.text === "offer") {
      update("prompt_suggestions_update", {
        suggestions: [
          { prompt },
          { prompt: [{ type: "text", text: "/side Another choice" }] },
          { prompt: [{ type: "text", text: '$review @"notes.md"' }] },
        ],
      });
    }
    if (v1) reply({ stopReason: "end_turn" });
    else update("state_update", { state: "idle", stopReason: "end_turn" });
  } else if (id !== undefined) reply({});
}

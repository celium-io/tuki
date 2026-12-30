import assert from "node:assert/strict";
import { test } from "node:test";
import { connectViewer, waitForViewer } from "./viewer.ts";

test("a failed viewer reports the handshake stage without exposing connection data", async () => {
  for (const opened of [false, true]) {
    const socket = {
      send() {},
      onopen() {},
      onerror(_event: unknown) {},
      onclose(_event: { code: number }) {},
    };
    const opening = connectViewer(socket as unknown as WebSocket, { token: "fixture" });
    if (opened) socket.onopen();
    socket.onerror({ error: new Error("private fixture data") });
    await assert.rejects(opening, {
      message: opened
        ? "Viewer connection failed before the first snapshot"
        : "Viewer connection failed before the socket opened",
    });
    const closing = connectViewer(socket as unknown as WebSocket, { token: "fixture" });
    if (opened) socket.onopen();
    socket.onclose({ code: 1006 });
    await assert.rejects(closing, {
      message: opened
        ? "Viewer closed 1006 before the first snapshot"
        : "Viewer closed 1006 before the socket opened",
    });
  }
});

async function viewer() {
  let id = 0;
  let sent: unknown;
  const socket = {
    send(data: string) {
      const frame = JSON.parse(data);
      id = frame.id;
      sent = frame.command;
    },
    close() {
      socket.onclose({ code: 1000 });
    },
    onmessage: (_event: { data: string }) => {},
    onclose: (_event: { code: number }) => {},
  };
  const emit = (packet: object) => socket.onmessage({ data: JSON.stringify(packet) });
  const opening = connectViewer(socket as unknown as WebSocket, { token: "fixture" });
  emit({ view: {} });
  return { client: await opening, emit, id: () => id, sent: () => sent };
}

test("typed draft edits use the latest revision and preserve explicit stale revisions", async () => {
  const { client, emit, id, sent } = await viewer();
  emit({ view: { threads: { notes: { draftRevision: 7 } } } });
  const edit = {
    type: "thread",
    threadId: "notes",
    action: { type: "setDraft", draft: "next" },
  } as const;
  const current = client.request(edit);
  assert.deepEqual(sent(), { ...edit, action: { ...edit.action, draftRevision: 7 } });
  emit({ id: id(), value: null });
  await current;
  const stale = { ...edit, action: { ...edit.action, draftRevision: 3 } };
  const rejected = client.request(stale);
  assert.deepEqual(sent(), stale);
  emit({ id: id(), error: "Draft changed" });
  await assert.rejects(rejected, /Draft changed/);
  await client.close();
});

test("a failure stays a rejection even when its display text is empty", async () => {
  const { client, emit, id } = await viewer();
  const result = client.requestRaw({ type: "projects" });
  emit({ id: id(), error: "", code: "futureError" });
  await assert.rejects(result, { message: "", code: "futureError" });

  const message = "Wait for model availability before sending.";
  const unknown = client.requestRaw({ type: "projects" });
  emit({ id: id(), error: message, code: "futureError" });
  await assert.rejects(unknown, { message, code: "futureError" });
  const legacy = client.requestRaw({ type: "projects" });
  emit({ id: id(), error: message });
  await assert.rejects(
    legacy,
    (error: unknown) => error instanceof Error && error.message === message && !("code" in error),
  );
  await client.close();
});

test("only the requesting viewer can complete its request", async () => {
  const a = await viewer();
  const b = await viewer();
  const result = a.client.requestRaw({ type: "projects" });
  b.emit({ id: a.id(), value: "wrong viewer" });
  a.emit({ id: a.id(), value: "right viewer" });
  assert.equal(await result, "right viewer");
  await a.client.close();
  await b.client.close();
});

test("one viewer matches concurrent replies in reverse order", { timeout: 5000 }, async () => {
  const { client, emit, id } = await viewer();
  const projects = client.request({ type: "projects" });
  const first = id();
  const agents = client.request({ type: "agents" });
  const second = id();
  assert.notEqual(first, second);
  emit({ id: second, value: [] });
  assert.deepEqual(await agents, []);
  emit({ id: first, value: { root: "sample", projects: ["sample"] } });
  assert.deepEqual(await projects, { root: "sample", projects: ["sample"] });
  await client.close();
});

test(
  "a stalled viewer times out without waiting for a close frame",
  { timeout: 5000 },
  async () => {
    const { client } = await viewer();
    const controller = new AbortController();
    const request = waitForViewer(controller.signal, client.request({ type: "projects" }));
    controller.abort(new Error("Request deadline"));
    await assert.rejects(request, /Request deadline/);
    await client.close();
  },
);

test("closing one viewer rejects only its outstanding requests", { timeout: 5000 }, async () => {
  const a = await viewer();
  const b = await viewer();
  const lost = assert.rejects(a.client.request({ type: "projects" }), /closed/i);
  const alsoLost = assert.rejects(a.client.request({ type: "agents" }), /closed/i);
  const kept = b.client.requestRaw({ type: "projects" });
  await a.client.close();
  b.emit({ id: b.id(), value: 42 });
  assert.equal(await kept, 42);
  await Promise.all([lost, alsoLost]);
  await assert.rejects(a.client.requestRaw({ type: "projects" }), /closed/i);
  await b.client.close();
});

test("typed requests validate fixture roots and accept false results", async () => {
  const { client, emit, id } = await viewer();
  const projects = client.request({ type: "projects" });
  emit({ id: id(), value: { root: null, projects: [] } });
  await assert.rejects(projects, /no project root/);
  const imported = client.request({ type: "imported", source: "fixture" });
  emit({ id: id(), value: false });
  assert.equal(await imported, false);
  await client.close();
  // @ts-expect-error A test cannot provide a second, invented response type.
  await assert.rejects(client.request<{ type: "ping" }, string>({ type: "ping" }), /closed/i);
});

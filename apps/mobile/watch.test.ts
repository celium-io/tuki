import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { statusUpdates } from "./status.ts";
import { plain, type WatchRequest, watchRelay, type WatchView } from "./watch.ts";

type Open = NonNullable<Parameters<typeof watchRelay>[3]>;
type Command = { type: string; action?: { type: string; text?: string; optionId?: string } };

const summary = {
  id: "garden",
  title: "Plan the garden",
  workspace: "/work/garden",
  provider: "sample",
  updated: 1,
  draft: "Private draft",
};
const first = {
  selected: "garden",
  threads: { garden: summary },
  projectFolders: [
    { id: "p", name: "garden", root: "/work/garden", primary: true, kind: "external" },
  ],
  preferences: { projectTitles: { "/work/garden": "Garden" } },
  chat: { status: "ready", permissions: [] as object[], paused: false },
  outbox: { images: [], queue: [] },
  entries: {
    start: 0,
    length: 2,
    changed: [
      [0, { type: "user", text: "What grows here?", position: 0 }],
      [1, { type: "agent", text: "**Beans** and `kale`.", position: 1 }],
    ],
  },
};

function harness(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const views: WatchView[] = [];
  const closed: string[] = [];
  const sockets: Socket[] = [];
  class Socket implements ReturnType<Open> {
    onopen: ReturnType<Open>["onopen"] = null;
    onmessage: ReturnType<Open>["onmessage"] = null;
    onclose: ReturnType<Open>["onclose"] = null;
    sent: { id: number; command: Command; selected?: string | null; device?: string }[] = [];
    ended = false;
    constructor() {
      sockets.push(this);
    }
    send(data: string) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.ended = true;
    }
    receive(packet: object) {
      this.onmessage?.({ data: JSON.stringify(packet) });
    }
    greet(view: object = first) {
      this.onopen?.();
      this.receive({ view });
    }
  }
  const relay = watchRelay(
    { url: "wss://workspace.example/client", device: "device" },
    (json) => views.push(JSON.parse(json)),
    (reason) => closed.push(reason),
    () => new Socket(),
  );
  const last = () => sockets.at(-1)!;
  let id = 0;
  return {
    views,
    closed,
    sockets,
    last,
    relay,
    ask(action: WatchRequest["action"], fields: Partial<WatchRequest> = {}) {
      const destination = views.at(-1)?.detail?.destination;
      return relay.receive({ id: String(++id), action, open: "garden", destination, ...fields });
    },
    async wait(ms: number) {
      t.mock.timers.tick(ms);
      for (let i = 0; i < 5; i++) await tick();
    },
    async connected(view: object = first) {
      const asking = this.ask("sync");
      await tick();
      last().greet(view);
      await asking;
      return views.at(-1)!;
    },
    actions: () => last().sent.flatMap(({ command }) => command?.action ?? []),
  };
}

test("the watch says why an agent stopped until it starts again", async (t) => {
  const h = harness(t);
  const text = "This agent needs you to sign in before it can answer.";
  const agentFailure = { kind: "signIn", text };
  const chat = { ...first.chat, status: "idle" };
  const threads = { garden: { ...summary, agentFailure } };
  const view = await h.connected({ ...first, chat, threads });
  assert.deepEqual(view.detail?.messages.at(-1), { role: "notice", text });
  h.last().receive({ view: { selected: "garden", chat: { ...chat, status: "starting" } } });
  await h.wait(300);
  assert.equal(h.views.at(-1)?.detail?.messages.at(-1)?.role, "agent");
});

test("the watch gets readable text and never a draft or a pairing", async (t) => {
  const h = harness(t);
  const view = await h.connected();
  assert.equal(h.last().sent[0]?.selected, "garden");
  assert.deepEqual(view.detail?.messages, [
    { role: "user", text: "What grows here?" },
    { role: "agent", text: "Beans and kale." },
  ]);
  assert.deepEqual(view.threads, [
    { id: "garden", title: "Plan the garden", project: "Garden", status: "idle" },
  ]);
  assert.deepEqual(view.projects, [{ root: "/work/garden", title: "Garden" }]);
  assert.ok(!JSON.stringify(h.views).includes("Private draft"));
  assert.ok(!JSON.stringify(h.views).includes("device"));
});

test("watch labels follow the project title across linked checkouts and renames", async (t) => {
  const h = harness(t);
  const workspace = "/trees/spring";
  const view = await h.connected({
    ...first,
    threads: { garden: { ...summary, workspace } },
    projectFolders: [
      ...first.projectFolders,
      { id: "p", name: "spring", root: workspace, primary: false, kind: "worktree" },
    ],
  });
  assert.equal(view.threads[0]?.project, "Garden / spring");
  assert.deepEqual(view.projects, [{ root: "/work/garden", title: "Garden" }]);
  h.last().receive({
    view: { selected: "garden", preferences: { projectTitles: { "/work/garden": "Orchard" } } },
  });
  await h.wait(300);
  assert.equal(h.views.at(-1)?.threads[0]?.project, "Orchard / spring");
  assert.deepEqual(h.views.at(-1)?.projects, [{ root: "/work/garden", title: "Orchard" }]);
});

test("plain text keeps the words and drops the markup", () => {
  assert.equal(
    plain(
      "## Plan\n\n- Water the **beans**\n- See [the guide](https://example.org)\n```sh\nls -a\n```",
    ),
    "Plan\n\n• Water the beans\n• See the guide\n\nls -a",
  );
  assert.equal(plain("2 * 3 * 4 and a_b_c"), "2 * 3 * 4 and a_b_c");
  assert.equal(
    plain("Check **this**\n```npm run deploy```\n- [Done](https://example.org)"),
    "Check this\nnpm run deploy\n• Done",
  );
  assert.equal(plain("```echo **raw** [a](b) 📖```"), "echo **raw** [a](b) 📖");
  assert.equal(plain("Run ``` echo `date` ``` now"), "Run echo `date` now");
  assert.equal(plain("**Run `foo`** and [`bar`](https://example.org)"), "Run foo and bar");
  assert.equal(plain("A ` literal and ``x``"), "A ` literal and x");
  assert.equal(plain("```sh\r\n# comment\r\n- literal\r\n```"), "# comment\n- literal");
});

test("a code-only reply stays available for speech within the watch budget", async (t) => {
  const h = harness(t);
  const text = "```" + "📖".repeat(4000) + "```";
  const view = await h.connected({
    ...first,
    entries: { start: 0, length: 1, changed: [[0, { type: "agent", text, position: 0 }]] },
  });
  assert.deepEqual(view.detail?.messages, [{ role: "agent", text: "📖".repeat(2999) + "…" }]);
  assert.ok(Buffer.byteLength(JSON.stringify(view)) < 40 * 1024);
});

test("a long answer fits in one watch message", async (t) => {
  const h = harness(t);
  const text = "📖".repeat(9000);
  const changed = Array.from({ length: 100 }, (_, i) => [i, { type: "agent", text, position: i }]);
  const view = await h.connected({ ...first, entries: { start: 0, length: 100, changed } });
  assert.equal(view.detail?.messages.length, 6);
  assert.ok(Array.from(view.detail.messages.at(-1)!.text).length > 2000);
  assert.ok(Buffer.byteLength(JSON.stringify(view)) < 40 * 1024);
});

test("the complete watch view fits without clipping an approval or a project path", async (t) => {
  const h = harness(t);
  const roots = Array.from({ length: 20 }, (_, i) => ("/" + "a".repeat(120)).repeat(10) + "/" + i);
  const projectFolders = roots.map((root) => ({ ...first.projectFolders[0], root }));
  const threads = Object.fromEntries(
    roots.map((workspace, i) => {
      const id = i ? "thread-" + i : "garden";
      return [id, { ...summary, id, title: "🌱".repeat(80), updated: 20 - i, workspace }];
    }),
  );
  const detail = "echo " + "🌱".repeat(1497);
  const permission = {
    type: "permission",
    hasInput: true,
    requestId: "p",
    title: "Run",
    detail,
    options: [{ id: "once", name: "Once", kind: "allow_once" }],
  };
  const entries = (text: string) => ({
    start: 0,
    length: 6,
    changed: Array.from({ length: 6 }, (_, i) => [i, { type: "agent", text, position: i }]),
  });
  const view = await h.connected({
    ...first,
    threads,
    projectFolders,
    preferences: {
      projectTitles: Object.fromEntries(roots.map((root) => [root, "🌱".repeat(40)])),
    },
    chat: { ...first.chat, permissions: [permission] },
    entries: entries("🌱".repeat(3000)),
  });
  assert.ok(Buffer.byteLength(JSON.stringify(view)) < 40 * 1024, "fit the entire watch reply");
  assert.equal(view.reply, "1");
  assert.equal(view.detail?.ask?.canAllow, true);
  assert.equal(view.detail.ask.detail, detail);
  assert.equal(view.detail.destination, JSON.stringify(["garden", "sample", null]));
  assert.equal(view.threads[0]?.id, "garden");
  assert.ok(view.projects.length > 0);
  assert.deepEqual(
    view.projects.map((p) => p.root),
    roots.slice(0, view.projects.length),
  );

  // Escaped control characters can use six bytes each, even in a short message.
  const escaped = "\u0001".repeat(3000);
  h.last().receive({
    view: {
      selected: "garden",
      entries: entries(escaped),
      chat: { ...first.chat, permissions: [{ ...permission, detail: escaped }] },
    },
  });
  await h.wait(300);
  const update = h.views.at(-1)!;
  assert.equal(update.reply, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(update)) < 40 * 1024);
  assert.equal(update.detail?.ask?.detail, escaped);
  assert.equal(update.detail.ask.canAllow, false);
  assert.equal(update.detail?.messages.at(-1)?.text, escaped);

  const oversized = { ...permission, requestId: "p".repeat(42000) };
  h.last().receive({
    view: { selected: "garden", chat: { ...first.chat, permissions: [oversized] } },
  });
  await h.wait(300);
  assert.equal(h.views.at(-1)?.detail, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(h.views.at(-1))) < 40 * 1024);
});

test("a large queue shows only the newest six messages within the watch budget", async (t) => {
  const h = harness(t);
  const queue = Array.from({ length: 100 }, (_, i) => ({ text: i + " " + "🌱".repeat(400) }));
  const view = await h.connected({ ...first, outbox: { images: [], queue } });
  assert.equal(view.detail?.messages.length, 6);
  assert.deepEqual(
    view.detail.messages.map((m) => m.text.split(" ")[0]),
    ["94", "95", "96", "97", "98", "99"],
  );
  assert.ok(Buffer.byteLength(JSON.stringify(view)) < 40 * 1024);
});

test("watch resume checks the displayed queue even when the count stays the same", async (t) => {
  const h = harness(t);
  const outbox = (queueRevision: string) => ({
    images: [],
    queue: [{ id: "one", text: "Check route" }],
    queueRevision,
  });
  const shown = await h.connected({
    ...first,
    chat: { ...first.chat, paused: true },
    outbox: outbox("first"),
  });
  h.last().receive({ view: { selected: "garden", outbox: outbox("second") } });
  await h.ask("resume", { destination: shown.detail!.destination });
  assert.deepEqual(h.actions(), []);
  assert.match(h.views.at(-1)?.note ?? "", /queue changed/);
  const sending = h.ask("resume");
  await tick();
  assert.deepEqual(h.actions(), [{ type: "resumeQueue", revision: "second" }]);
  h.last().receive({ id: h.last().sent.at(-1)!.id, value: null });
  h.last().receive({ view: { selected: "garden", chat: first.chat, outbox: first.outbox } });
  await sending;
  assert.equal(h.views.at(-1)?.result, "ok");
});

test("a watch reply stays with the provider and handoff it was written for", async (t) => {
  const h = harness(t);
  const original = await h.connected();
  const destination = original.detail!.destination;
  for (const changed of [{ provider: "other" }, { handoffPosition: 123 }]) {
    h.last().receive({
      view: { selected: "garden", threads: { garden: { ...summary, ...changed } } },
    });
    const sending = h.ask("send", { destination, text: "For the original agent" });
    await tick();
    assert.deepEqual(h.actions(), [], "a stale reply must never reach another session");
    await sending;
    assert.equal(h.views.at(-1)?.result, "failed");
    assert.match(h.views.at(-1)?.note ?? "", /agent changed/i);
  }
});

test("a message sent while the connection drops is uncertain and never repeated", async (t) => {
  const h = harness(t);
  await h.connected();
  const sending = h.ask("send", { text: "Add tomatoes" });
  await tick();
  assert.deepEqual(h.actions(), [
    { type: "sendIndependent", expectedProvider: "sample", text: "Add tomatoes" },
  ]);
  h.last().onclose?.({ code: 1006 });
  await sending;
  assert.equal(h.views.at(-1)?.result, "uncertain");
  assert.equal(h.views.at(-1)?.state, "offline");
  const next = h.ask("sync");
  await tick();
  assert.equal(h.sockets.length, 2);
  h.last().greet();
  await next;
  assert.deepEqual(h.actions(), []);
  assert.equal(h.views.at(-1)?.state, "ready");
});

test("a replacement chat clears old progress and keeps unchanged sections", async (t) => {
  const h = harness(t);
  const working = { ...first.chat, status: "working" };
  const patch = async (sections: object) => {
    h.last().receive({ view: { selected: "garden", ...sections } });
    await h.wait(300);
    return h.views.at(-1)!.detail!;
  };
  await h.connected();
  for (const [flag, label] of [
    ["importing", "Importing conversation…"],
    ["applyingModel", "Applying model…"],
  ] as const) {
    const starting = { ...first.chat, status: "starting", [flag]: true };
    assert.equal((await patch({ chat: starting })).doing, label);
    const queued = await patch({ outbox: { images: [], queue: [{ id: "q", text: "Peas" }] } });
    assert.equal(queued.doing, label);
    const current = await patch({ chat: working });
    assert.equal(current.doing, "Thinking…");
    assert.equal(current.messages.at(-1)?.text, "Peas");
    const updated = await patch({
      entries: { start: 0, length: 2, changed: [[1, { type: "agent", text: "Beans" }]] },
    });
    assert.deepEqual(
      updated.messages.map((m) => m.text),
      ["What grows here?", "Beans", "Peas"],
    );
    const cleared = await patch({ outbox: first.outbox });
    assert.equal(cleared.messages.at(-1)?.text, "Beans");
    assert.equal(cleared.doing, "Thinking…");
  }
});

test("a connection lost in sleep is replaced before a message is sent", async (t) => {
  const h = harness(t);
  await h.connected();
  await h.wait(20000);
  const old = h.last();
  old.receive({ view: { selected: "garden", chat: first.chat } });
  old.receive({ id: 999, value: null });
  const sending = h.ask("send", { text: "Add tomatoes" });
  await tick();
  assert.equal(
    h.last().sent.at(-1)?.command.type,
    "ping",
    "ask the computer before sending over an old connection",
  );
  old.receive({ view: { selected: "garden" } });
  await h.wait(3000);
  assert.equal(old.ended, true);
  assert.equal(old.sent.length, 2, "only the handshake and probe reached the old socket");
  assert.equal(h.sockets.length, 2);
  h.last().greet();
  await h.wait(0);
  assert.deepEqual(h.actions(), [
    { type: "sendIndependent", expectedProvider: "sample", text: "Add tomatoes" },
  ]);
  h.last().receive({ id: h.last().sent.at(-1)!.id, value: null });
  await h.wait(0);
  await h.wait(1000);
  await sending;
  assert.equal(h.views.at(-1)?.result, "ok");
});

test("only a matching ping reply makes the connection fresh again", async (t) => {
  const h = harness(t);
  await h.connected();
  await h.wait(5000);
  const sync = h.ask("sync");
  await tick();
  const ping = h.last().sent.at(-1)!;
  assert.deepEqual(ping.command, { type: "ping" });
  h.last().receive({ id: ping.id, value: null });
  await sync;
  await h.wait(4900);
  await h.ask("sync");
  assert.equal(h.last().sent.length, 2);
  assert.equal(h.sockets.length, 1);
});

test("closing during a probe cancels pending sends until the next watch request", async (t) => {
  const h = harness(t);
  await h.connected();
  await h.wait(5000);
  const pending = h.ask("send", { text: "Peas" });
  const queued = h.ask("send", { text: "Beans" });
  await tick();
  assert.equal(h.last().sent.at(-1)?.command.type, "ping");
  h.relay.close();
  await h.wait(0);
  assert.equal(h.sockets.length, 1, "expiration must not reconnect");
  await Promise.all([pending, queued]);
  assert.deepEqual(h.actions(), []);
  assert.deepEqual(
    h.views.slice(-2).map((v) => v.result),
    ["failed", "failed"],
  );
  await h.connected();
  assert.equal(h.sockets.length, 2);
  assert.deepEqual(h.actions(), []);
});

test("revocation during a probe clears the view and stops the send", async (t) => {
  const h = harness(t);
  await h.connected();
  await h.wait(5000);
  const send = h.ask("send", { text: "Peas" });
  const queued = h.ask("send", { text: "Beans" });
  await tick();
  h.last().onclose?.({ code: 4401 });
  await h.wait(0);
  assert.equal(h.sockets.length, 1);
  await send;
  await queued;
  assert.equal(h.views.at(-1)?.state, "revoked");
  assert.equal(h.views.at(-1)?.result, "failed");
  assert.deepEqual(h.actions(), []);
});

test("a request that waited longer than the watch did changes nothing", async (t) => {
  const h = harness(t);
  await h.connected();
  const sending = h.ask("send", { text: "First" });
  const late = h.ask("send", { text: "Second" });
  await tick();
  await h.wait(16000);
  await sending;
  await late;
  assert.deepEqual(
    h.actions().map((action) => action.text),
    ["First"],
  );
  assert.deepEqual(
    h.views.slice(-2).map((view) => view.result),
    ["uncertain", "failed"],
  );
});

test("a refresh the watch no longer waits for does not connect again", async (t) => {
  const h = harness(t);
  const first = h.ask("sync");
  const second = h.ask("sync");
  await tick();
  await h.wait(16000);
  await first;
  await second;
  assert.equal(h.sockets.length, 1);
});

test("a queued refresh connects only for the time it has left", async (t) => {
  const h = harness(t);
  const first = h.ask("sync");
  await tick();
  await h.wait(1000);
  const second = h.ask("sync");
  await h.wait(14000);
  await first;
  assert.equal(h.sockets.length, 2);
  await h.wait(1000);
  assert.ok(h.last().ended, "stop when the watch stops waiting");
  await second;
});

test("a conversation created too late stays empty", async (t) => {
  const h = harness(t);
  await h.connected();
  const creating = h.relay.receive({ id: "new", action: "create", text: "Plan the pond" });
  await tick();
  const asked = h.last().sent.at(-1)!;
  assert.equal(asked.command.type, "newScratch");
  await h.wait(14000);
  h.last().receive({ id: asked.id, value: null });
  await h.wait(2000);
  const pond = { ...summary, id: "pond", title: "", transient: true };
  h.last().receive({ view: { ...first, selected: "pond", threads: { pond } } });
  await h.wait(0);
  await creating;
  assert.deepEqual(
    h.actions().map(({ type }) => type),
    [],
    "the watch already said that nothing was confirmed",
  );
  assert.equal(h.views.at(-1)?.result, "failed");
});

test("a computer that rejects or predates a request says why", async (t) => {
  const h = harness(t);
  await h.connected();
  const first = h.ask("send", { text: "Peas" });
  const second = h.ask("send", { text: "Beans" });
  await tick();
  assert.deepEqual(
    h.actions().map((action) => action.text),
    ["Peas"],
  );
  const id = h.last().sent.at(-1)!.id;
  const error = "The agent changed. Review this thread and try again.";
  h.last().receive({ id, error });
  await first;
  assert.equal(h.views.at(-1)?.result, "failed");
  assert.equal(h.views.at(-1)?.note, error);
  await tick();
  assert.deepEqual(
    h.actions().map((action) => action.text),
    ["Peas", "Beans"],
  );
  h.last().receive({ id, error: "Late duplicate" });
  h.last().receive({ id: h.last().sent.at(-1)!.id, error: "Invalid phone command." });
  await second;
  assert.equal(h.views.at(-1)?.result, "failed");
  assert.equal(h.views.at(-1)?.note, "Update Tuki on your computer.");
});

test("a coded rejection never acknowledges or replays a watch message", async (t) => {
  const h = harness(t);
  await h.connected();
  for (const error of ["", "Invalid phone command."]) {
    const sending = h.ask("send", { text: "Peas" });
    await tick();
    h.last().receive({ id: h.last().sent.at(-1)!.id, error, code: "futureCode" });
    await h.wait(0);
    await h.wait(1000);
    await sending;
    assert.equal(h.views.at(-1)?.result, "failed");
    assert.equal(h.views.at(-1)?.note, error || undefined);
    assert.ok(!JSON.stringify(h.views).includes("futureCode"));
  }
  assert.equal(h.actions().length, 2);
  h.last().onclose?.({ code: 1006 });
  await h.connected();
  assert.deepEqual(h.actions(), []);
  const sending = h.ask("send", { text: "New beans" });
  await tick();
  h.last().receive({ id: h.last().sent.at(-1)!.id, value: false });
  await h.wait(0);
  await h.wait(1000);
  await sending;
  assert.equal(h.views.at(-1)?.result, "ok");
});

test("Allow is offered only beside the complete command", async (t) => {
  const h = harness(t);
  const options = [
    { id: "always", name: "Always", kind: "allow_always" },
    { id: "once", name: "Once", kind: "allow_once" },
  ];
  const request = {
    type: "permission",
    requestId: "r",
    title: "Run",
    detail: "ls",
    hasInput: true,
    options,
  };
  const waiting = (permission: object) => ({
    ...first,
    chat: { status: "working", permissions: [permission], paused: false },
  });
  assert.equal((await h.connected(waiting(request))).detail?.ask?.canAllow, true);
  const literal = '{"command":"do not rewrite"}';
  h.last().receive({
    view: {
      selected: "garden",
      chat: waiting({ ...request, presentation: "command", detail: literal }).chat,
    },
  });
  await h.wait(300);
  assert.equal(h.views.at(-1)?.detail?.ask?.detail, literal);
  for (const hidden of [
    { ...request, presentation: "command", detail: "ls ".repeat(2000) },
    { ...request, hasInput: undefined },
    { ...request, hasInput: false, detail: "/work/file:3" },
    { ...request, hasInput: false, detail: "Terminal 7" },
    { ...request, hasInput: false, detail: '{"command":"output only"}' },
    { ...request, detail: "" },
    { ...request, detail: "  \n " },
    { ...request, detail: '" "' },
    { ...request, detail: '{"command":""}' },
    { ...request, detail: '{"command":" ","cwd":"/work"}' },
    { ...request, detail: '{"command":" "}\n/work' },
    { ...request, detail: '{"command":"\\u200b"}\n/work' },
    { ...request, detail: '{"command":""}\nSome output\n/work/file:3' },
    { ...request, detail: "{}" },
    { ...request, detail: "null" },
    { ...request, detail: "ls ".repeat(2000) },
    { ...request, options: options.slice(0, 1) },
    { ...request, options: [...options, { id: "folder", name: "Folder", kind: "allow_once" }] },
  ]) {
    h.last().receive({ view: { selected: "garden", chat: waiting(hidden).chat } });
    await h.wait(300);
    assert.equal(
      h.views.at(-1)?.detail?.ask?.canAllow,
      false,
      "never allow a command that is only partly shown",
    );
    const response = h.ask("respond", { ask: "r", allow: true });
    await tick();
    const last = h.last().sent.at(-1)!;
    if (last.command?.type === "ping") h.last().receive({ id: last.id, value: null });
    await response;
    assert.equal(h.views.at(-1)?.result, "failed");
  }
  assert.deepEqual(h.actions(), []);
  const denying = h.ask("respond", { ask: "r", allow: false });
  await tick();
  assert.deepEqual(h.actions(), [{ type: "respond", requestId: "r", optionId: null }]);
  h.last().receive({ id: h.last().sent.at(-1)!.id });
  await tick();
  await h.wait(1000);
  await denying;
});

test("watch answers respect character bounds and exact choices", async (t) => {
  const h = harness(t);
  const schema = JSON.stringify({
    type: "object",
    required: ["tag", "choice"],
    properties: {
      tag: { type: "string", title: "Tag", minLength: 1, maxLength: 1 },
      choice: {
        type: "string",
        enum: [" a ", "a"],
        enumNames: ["First", "Second"],
        default: " a ",
      },
      enabled: { type: "boolean", default: false },
    },
  });
  const view = await h.connected({
    ...first,
    chat: {
      ...first.chat,
      permissions: [{ type: "question", requestId: "q", message: "Pick", schema }],
    },
  });
  assert.equal(view.detail?.ask?.fields[1]?.options?.[0]?.title, "First (default)");
  assert.equal(view.detail?.ask?.fields[2]?.options?.[1]?.title, "No (default)");
  for (const tag of ["📖x", " "]) {
    await h.ask("answer", { ask: "q", values: { tag, choice: "a" } });
    assert.equal(h.views.at(-1)?.result, "failed");
  }
  const reply = h.ask("answer", {
    ask: "q",
    values: { tag: "📖", choice: " a ", enabled: "false" },
  });
  await tick();
  assert.deepEqual(h.actions(), [
    {
      type: "answer",
      requestId: "q",
      action: "accept",
      content: '{"tag":"📖","choice":" a ","enabled":false}',
    },
  ]);
  h.last().receive({ id: h.last().sent.at(-1)!.id });
  await tick();
  await h.wait(1000);
  await reply;
});

test("a short free-text answer explains the minimum without offering choices", async (t) => {
  const h = harness(t);
  const schema = JSON.stringify({
    type: "object",
    properties: { note: { type: "string", minLength: 3 } },
  });
  await h.connected({
    ...first,
    chat: {
      ...first.chat,
      permissions: [{ type: "question", requestId: "q", message: "Pick", schema }],
    },
  });
  await h.ask("answer", { ask: "q", values: { note: "📖x" } });
  assert.match(h.views.at(-1)?.note ?? "", /at least 3 characters/);
  assert.deepEqual(h.actions(), []);
});

test("only optional plain companions of numbered choices are grouped", async (t) => {
  const h = harness(t);
  const choice = { type: "string", enum: ["a", "b"] };
  const other = { type: "string", title: "Other" };
  const schema = JSON.stringify({
    type: "object",
    required: ["question_1_custom"],
    properties: {
      question_0_custom: other,
      question_0: choice,
      question_1: choice,
      question_1_custom: other,
      question_2: choice,
      question_2_custom: choice,
    },
  });
  const view = await h.connected({
    ...first,
    chat: {
      ...first.chat,
      permissions: [{ type: "question", requestId: "q", message: "Route", schema }],
    },
  });
  const fields = view.detail?.ask?.fields;
  assert.deepEqual(
    fields?.map((f) => f.name),
    ["question_0", "question_1", "question_1_custom", "question_2", "question_2_custom"],
  );
  assert.deepEqual(fields?.[0]?.custom, { name: "question_0_custom", title: "Other" });
  assert.equal(fields?.[2]?.optional, false);
});

test("a form the watch cannot show goes to the phone", async (t) => {
  const h = harness(t);
  const question = (properties: object, url: string | null = null) => ({
    selected: "garden",
    chat: {
      status: "working",
      paused: false,
      permissions: [
        {
          type: "question",
          requestId: "q",
          message: "Pick",
          schema: JSON.stringify({ type: "object", properties }),
          url,
        },
      ],
    },
  });
  await h.connected();
  h.last().receive({ view: question({ a: { type: "string" } }) });
  await h.ask("answer", { ask: "q", values: { a: "  " } });
  assert.equal(h.views.at(-1)?.result, "failed");
  for (const view of [
    question({ amount: { type: "integer" } }),
    question({ text: { type: "string", default: "Read first" } }),
    question({ text: { type: "string", format: "email" } }),
    question({ text: { type: "string", enum: [" ", "a"] } }),
    question({ text: { type: "string", enum: ["a", " a "] } }),
    question({ text: { type: "string", enum: ["Skip", "Go"] } }),
    question({ text: { type: "string", enum: ["Decline", "Go"] } }),
    question({
      question_0: { type: "string", enum: ["Lake", "Other"] },
      question_0_custom: { type: "string", title: "Other" },
    }),
    question({ é: { type: "string" }, "e\u0301": { type: "string" } }),
    question({ text: { type: "string", enum: ["a"], default: "b" } }),
    question({ text: { type: "string", maxLength: 0 } }),
    question({ many: { type: "array", items: { enum: ["a"] } } }),
    question({}),
    question({ a: { type: "string" } }, "https://example.org"),
  ]) {
    h.last().receive({ view });
    await h.ask("answer", { ask: "q", values: { a: "1", amount: "1" } });
    assert.equal(h.views.at(-1)?.detail?.ask?.canAllow, false);
    assert.equal(h.views.at(-1)?.result, "failed");
  }
  assert.deepEqual(h.actions(), []);
});

test("a quiet watch hangs up, and changes reach a watch that is still there", async (t) => {
  const h = harness(t);
  await h.connected();
  const count = h.views.length;
  h.last().receive({ view: { selected: "garden", chat: { status: "working", permissions: [] } } });
  h.last().receive({ view: { selected: "garden", chat: { status: "working", permissions: [] } } });
  await h.wait(300);
  assert.equal(h.views.length, count + 1);
  assert.equal(h.views.at(-1)?.detail?.status, "running");
  h.last().receive({ view: { selected: "garden" } });
  await h.wait(300);
  assert.equal(h.views.length, count + 1, "nothing changed");
  await h.wait(45000);
  assert.deepEqual(h.closed, ["quiet"]);
  assert.ok(h.last().ended);
});

for (const [code, state] of [
  [4401, "revoked"],
  [4406, "update"],
  [1006, "offline"],
] as const) {
  test(`a socket closed with ${code} reports ${state} without retrying`, async (t) => {
    const h = harness(t);
    const asking = h.ask("sync");
    await tick();
    h.last().onclose?.({ code });
    await asking;
    assert.equal(h.views.at(-1)?.state, state);
    assert.equal(h.views.at(-1)?.detail, undefined);
    if (code === 4401) await h.ask("sync");
    assert.equal(h.sockets.length, 1);
    assert.deepEqual(h.closed, code === 4401 ? ["revoked"] : []);
  });
}

test("settled, archived and side conversations stay off the watch until they need an answer", async (t) => {
  const h = harness(t);
  const threads = {
    garden: summary,
    settled: { ...summary, id: "settled", organization: { type: "settled" } },
    asking: { ...summary, id: "asking", organization: { type: "settled" }, waiting: true },
    archived: { ...summary, id: "archived", archived: true },
    side: { ...summary, id: "side", sideChat: true },
    question: { ...summary, id: "question", sideChat: true, waiting: true },
  };
  const view = await h.connected({ ...first, threads });
  assert.deepEqual(
    view.threads.map((thread) => thread.id),
    ["asking", "question", "garden"],
  );
  assert.equal(view.waiting, 2);
});

test("widgets get counts when they change and before they expire, never titles", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const sent: string[] = [];
  let threads: Record<string, typeof summary & { busy?: boolean }> | undefined = {
    garden: summary,
    orchard: {
      ...summary,
      id: "orchard",
      get updated(): number {
        throw new Error("Widgets need counts only");
      },
    },
  };
  const status = statusUpdates(
    async (counts) => void sent.push(counts),
    () => threads,
  );
  status.update();
  status.update();
  assert.deepEqual(
    sent.map((s) => JSON.parse(s)),
    [{ running: 0, waiting: 0, completed: 0, updatedAt: 1_000_000 }],
  );
  threads = { garden: { ...summary, busy: true } };
  status.update();
  assert.equal(JSON.parse(sent[1]!).running, 1);
  t.mock.timers.tick(25000);
  assert.equal(sent.length, 3);
  threads = undefined;
  t.mock.timers.tick(25000);
  t.mock.timers.tick(25000);
  assert.equal(sent.length, 3, "a locked phone sends nothing");
});

test("widgets retry a failed publication without invalidating a newer one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const first = Promise.withResolvers<void>();
  const retry = Promise.withResolvers<void>();
  const sent: number[] = [];
  let busy = false;
  const status = statusUpdates(
    (counts) => {
      sent.push(JSON.parse(counts).running);
      return [first.promise, retry.promise][sent.length - 1] ?? Promise.resolve();
    },
    () => ({ garden: { ...summary, busy } }),
  );
  status.update();
  first.reject(new Error("No connection"));
  await first.promise.catch(() => {});
  status.update();
  assert.deepEqual(sent, [0, 0]);
  busy = true;
  status.update();
  busy = false;
  status.update();
  retry.reject(new Error("Old publication failed"));
  await retry.promise.catch(() => {});
  status.update();
  assert.deepEqual(sent, [0, 0, 1, 0]);
  status.stop();
  t.mock.timers.tick(25000);
  assert.equal(sent.length, 4);
});

test("a message shows while the agent starts and says what it waits for", async (t) => {
  const h = harness(t);
  await h.connected();
  const show = async (chat: object, queue: object[] = []) => {
    h.last().receive({ view: { selected: "garden", chat, outbox: { images: [], queue } } });
    await h.wait(300);
    return h.views.at(-1)!.detail!;
  };
  const starting = await show({ ...first.chat, status: "starting" }, [
    { id: "q", text: "Add peas" },
  ]);
  assert.deepEqual(starting.messages.at(-1), { role: "user", text: "Add peas" });
  assert.equal(starting.doing, "Connecting…");
  assert.equal((await show({ ...first.chat, status: "working" })).doing, "Thinking…");
  const held = await show({ ...first.chat, paused: true }, [{ id: "q", text: "Add peas" }]);
  assert.equal(held.held, 1);
  assert.equal(held.messages.at(-1)?.role, "agent");
  const handoff = await show(
    { ...first.chat, paused: true, resumeHistoryRecipient: "Codex · Work" },
    [{ id: "q", text: "Add peas" }],
  );
  assert.deepEqual(handoff.messages.at(-1), {
    role: "notice",
    text: "Sending waiting messages shares conversation history with Codex · Work.",
  });
  assert.equal((await show(first.chat)).messages.at(-1)?.role, "agent");
  h.last().receive({
    view: { selected: "garden", threads: { garden: { ...summary, waiting: true } } },
  });
  const workState = { type: "workState", state: "requires_action" };
  const attention = await show({ ...first.chat, workState });
  assert.equal(attention.status, "waiting");
  assert.equal(attention.doing, "Agent needs your attention");
  assert.ok(attention.canSend && !attention.ask);
});

test("a usage limit says where to continue and still takes a reply", async (t) => {
  const h = harness(t);
  const quotaPause = { id: "limit", scheduled: false };
  const { detail } = await h.connected({
    ...first,
    threads: { garden: { ...summary, waiting: true, quotaPause } },
  });
  assert.equal(detail?.status, "waiting");
  assert.equal(detail.doing, "Choose how to continue on your phone.");
  assert.equal(detail.canSend, true);
  const threads = { garden: { ...summary, quotaPause: { ...quotaPause, scheduled: true } } };
  h.last().receive({ view: { selected: "garden", threads } });
  await h.wait(300);
  assert.equal(h.views.at(-1)?.detail?.doing, "Waiting for the usage limit to reset.");
});

test("a command is shown as it will run, with every other value beside it", async (t) => {
  const h = harness(t);
  await h.connected();
  const detail = async (detail: string) => {
    const permission = {
      type: "permission",
      requestId: "p" + detail.length,
      title: "Run",
      detail,
      hasInput: true,
    };
    const permissions = [{ ...permission, options: [{ id: "a", name: "", kind: "allow_once" }] }];
    h.last().receive({ view: { selected: "garden", chat: { ...first.chat, permissions } } });
    await h.wait(300);
    return h.views.at(-1)!.detail!.ask!.detail;
  };
  const permissions = [
    { type: "permission", requestId: "s", owner: "tests", title: "Run", detail: "ls", options: [] },
  ];
  h.last().receive({ view: { selected: "garden", chat: { ...first.chat, permissions } } });
  await h.wait(300);
  assert.equal(h.views.at(-1)?.detail?.ask?.title, "Subagent · tests\nRun");
  assert.equal(await detail('{"command":"ls \\"a b\\""}'), 'ls "a b"');
  assert.equal(await detail('{"command":"ls","cwd":"/work"}'), "ls\ncwd: /work");
  const located = '{"command":"ls"}\nSome output\n/work/file:3';
  assert.equal(await detail(located), located);
  assert.equal(h.views.at(-1)?.detail?.ask?.canAllow, true);
  for (const other of ['{"files":["a"]}', "[1]", "plain text"])
    assert.equal(await detail(other), other);
  assert.equal(await detail("{}"), "");
});

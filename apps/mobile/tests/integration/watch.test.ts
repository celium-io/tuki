import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ThreadAction } from "@tuki/protocol";
import { useServer, connect, latestChat } from "@tuki/testing/workspace-rpc";
import { createThread, nativeSocket, phoneThreads, startPhoneHost } from "@tuki/testing/phone-host";
import { type WatchRequest, watchRelay, type WatchView } from "../../watch.ts";

useServer();

type Host = Awaited<ReturnType<typeof startPhoneHost>>;

function watch(t: TestContext, { url, device }: Pick<Host, "url" | "device">) {
  const views: WatchView[] = [];
  const closed: string[] = [];
  let sockets = 0;
  let pings = 0;
  const relay = watchRelay(
    { url, device },
    (json) => views.push(JSON.parse(json)),
    (reason) => closed.push(reason),
    (address) => {
      sockets++;
      const socket = nativeSocket(address);
      const send = socket.send.bind(socket);
      t.mock.method(socket, "send", (data: string) => {
        if (JSON.parse(data).command?.type === "ping") pings++;
        send(data);
      });
      return socket as unknown as ReturnType<NonNullable<Parameters<typeof watchRelay>[3]>>;
    },
  );
  t.after(relay.close);
  return {
    views,
    closed,
    connections: () => sockets,
    pings: () => pings,
    async ask(action: WatchRequest["action"], fields: Partial<WatchRequest> = {}) {
      const id = crypto.randomUUID();
      await relay.receive({ id, action, ...fields });
      const reply = views.findLast((view) => view.reply === id);
      assert.ok(reply, "every request gets an answer");
      return reply;
    },
    shows(check: (view: WatchView) => unknown) {
      return t.waitFor(
        () => {
          const view = views.at(-1);
          assert.ok(view);
          assert.ok(check(view), JSON.stringify(view.detail));
          return view;
        },
        { timeout: 15000 },
      );
    },
  };
}

async function ready(t: TestContext, { desktop }: Host, threadId: string) {
  await t.waitFor(() => assert.equal(latestChat(desktop, threadId)?.status, "ready"), {
    timeout: 15000,
  });
}

test("a watch reads, replies and follows the answer without touching the phone or a draft", async (t) => {
  const host = await startPhoneHost();
  t.after(host.stop);
  const draft = "Keep this draft on the computer";
  const open = await createThread(t, host.desktop, draft);
  await ready(t, host, open);
  const selected = host.phone.views.at(-1)?.selected;
  const wrist = watch(t, host);

  const list = await wrist.ask("sync");
  assert.equal(list.state, "ready");
  assert.equal(list.detail, undefined);
  assert.ok(list.threads.some((thread) => thread.id === open));
  assert.ok(!JSON.stringify(list).includes(draft));

  const conversation = await wrist.ask("sync", { open });
  assert.equal(conversation.detail?.id, open);
  assert.ok(conversation.detail.canSend);

  const destination = conversation.detail.destination;
  assert.ok(destination);
  const refused = await wrist.ask("send", { open, destination: "stale", text: "Do not send" });
  assert.equal(refused.result, "failed");
  assert.match(refused.note ?? "", /agent changed/i);
  const sent = await wrist.ask("send", {
    open,
    destination,
    text: " context test from the wrist ",
  });
  assert.equal(sent.result, "ok");
  const { detail } = await wrist.shows((view) => view.detail?.messages.at(-1)?.role === "agent");
  assert.deepEqual(
    detail?.messages.slice(-2).map(({ role, text }) => [role, text]),
    [
      ["user", "context test from the wrist"],
      ["agent", "Blocks text"],
    ],
  );
  await wrist.shows((view) => view.detail?.status === "finished" && view.detail.canSend);
  assert.equal(wrist.connections(), 1);
  assert.equal(host.phone.views.at(-1)?.selected, selected, "the phone keeps its conversation");
  assert.equal((await connect(open)).views[0].threads[open]?.draft, draft);

  const before = wrist.pings();
  const later = Date.now() + 6000;
  const clock = t.mock.method(Date, "now", () => later);
  const back = await wrist.ask("sync");
  clock.mock.restore();
  assert.equal(back.detail, undefined);
  assert.equal(back.state, "ready");
  assert.equal(wrist.pings(), before + 1);
  assert.equal(wrist.connections(), 1, "the paired server answered the probe");
});

test("a watch discloses handoff history before sending waiting messages", async (t) => {
  const host = await startPhoneHost();
  t.after(host.stop);
  const { desktop } = host;
  const open = await createThread(t, desktop, "Keep this draft");
  await ready(t, host, open);
  const wrist = watch(t, host);
  const act = (action: ThreadAction) => desktop.request({ type: "thread", threadId: open, action });
  await act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.ok(latestChat(desktop, open)?.permissions.length), {
    timeout: 15000,
  });
  await act({ type: "submit", text: "Check the trail" });
  await act({ type: "stop" });
  await t.waitFor(() => assert.ok(latestChat(desktop, open)?.canHandoff), { timeout: 15000 });
  await act({ type: "handoff", from: "claude", provider: "codex" });
  await t.waitFor(
    () => assert.ok(desktop.views.some((v) => v.threads?.[open]?.provider === "codex")),
    { timeout: 15000 },
  );
  await ready(t, host, open);
  const { detail } = await wrist.ask("sync", { open });
  assert.equal(detail?.held, 1);
  assert.deepEqual(detail.messages.at(-1), {
    role: "notice",
    text: "Sending waiting messages shares conversation history with Codex.",
  });
  const reply = await wrist.ask("resume", { open, destination: detail.destination });
  assert.equal(reply.result, "ok");
  const sent = await wrist.shows(
    (view) =>
      view.detail?.messages.at(-1)?.text.includes("Check the trail") &&
      view.detail.messages.at(-1)?.role === "agent",
  );
  assert.equal(sent.detail?.held, 0);
  assert.match(
    sent.detail.messages.at(-1)!.text,
    /approval.*Permission cancelled.*Check the trail/s,
  );
  assert.ok(
    !sent.detail?.messages.some((message) => message.text.includes("Sending waiting messages")),
  );
});

test("a watch keeps a one-line code span in both the prompt and the spoken reply", async (t) => {
  const host = await startPhoneHost();
  t.after(host.stop);
  const wrist = watch(t, host);
  const text = "Check this\n```npm run deploy```";
  const created = await wrist.ask("create", { text });
  assert.equal(created.result, "ok");
  const { detail } = await wrist.shows((v) => v.detail?.messages.at(-1)?.role === "agent");
  assert.deepEqual(detail?.messages.slice(-2), [
    { role: "user", text: "Check this\nnpm run deploy" },
    { role: "agent", text: "Received: Check this\nnpm run deploy" },
  ]);
});

test("a watch sends one answer per route question and can skip both", async (t) => {
  const host = await startPhoneHost();
  t.after(host.stop);
  const wrist = watch(t, host);
  const created = await wrist.ask("create", { text: "pick a route" });
  const { id: open, destination } = created.detail!;
  const question = (await wrist.shows((v) => v.detail?.ask)).detail!.ask!;
  assert.deepEqual(
    question.fields.map((f) => f.title),
    ["Which season?", "Which route?"],
  );
  assert.deepEqual(
    question.fields.map((f) => f.custom),
    [
      { name: "question_0_custom", title: "Other" },
      { name: "question_1_custom", title: "Other" },
    ],
  );
  const target = { open, destination, ask: question.id };
  const values = { question_0: "Summer", question_1_custom: "River" };
  assert.equal(
    (await wrist.ask("answer", { ...target, values: { ...values, question_1: "Hill" } })).result,
    "failed",
  );
  assert.equal((await wrist.ask("respond", { ...target, allow: true })).result, "failed");
  assert.equal((await wrist.ask("answer", { ...target, values })).result, "ok");
  await wrist.shows(
    (v) =>
      v.detail?.canSend &&
      v.detail.messages.at(-1)?.text ===
        'Report accept {"question_0":"Summer","question_1_custom":"River"}',
  );
  await wrist.ask("send", { open, destination, text: "pick a route" });
  const next = (await wrist.shows((v) => v.detail?.ask)).detail!.ask!;
  assert.equal((await wrist.ask("answer", { ...target, values })).result, "failed");
  assert.equal(
    (await wrist.ask("answer", { open, destination, ask: next.id, values: {} })).result,
    "ok",
  );
  await wrist.shows((v) => v.detail?.messages.at(-1)?.text === "Report accept {}");
});

test("a watch corrects a short answer and sends the exact option and one emoji", async (t) => {
  const host = await startPhoneHost();
  t.after(host.stop);
  const wrist = watch(t, host);
  const created = await wrist.ask("create", { text: "pick a marker" });
  const { id: open, destination } = created.detail!;
  const question = (await wrist.shows((v) => v.detail?.ask)).detail!.ask!;
  const target = { open, destination, ask: question.id };
  const color = question.fields.find((f) => f.name === "color")!.options![0]!;
  assert.equal(color.value, " red ");
  assert.match(color.title, /default/);
  assert.equal((await wrist.ask("answer", { ...target, values: {} })).result, "failed");
  const values = { color: color.value, icon: "🌲" };
  const short = await wrist.ask("answer", { ...target, values: { ...values, note: "🌲x" } });
  assert.equal(short.result, "failed");
  assert.match(short.note ?? "", /at least 3 characters/);
  assert.equal(short.detail?.ask?.id, question.id);
  assert.equal((await wrist.ask("answer", { ...target, values })).result, "ok");
  await wrist.shows(
    (v) => v.detail?.messages.at(-1)?.text === 'Report accept {"color":" red ","icon":"🌲"}',
  );
});

test("a watch may deny but never approve output and locations without tool input", async (t) => {
  const host = await startPhoneHost();
  t.after(host.stop);
  const open = await createThread(t, host.desktop, "Saved");
  await ready(t, host, open);
  const wrist = watch(t, host);
  const destination = (await wrist.ask("sync", { open })).detail!.destination;
  await wrist.ask("send", { open, destination, text: "approval without input" });
  const request = (await wrist.shows((view) => view.detail?.ask)).detail!.ask!;
  assert.match(request.detail, /output only/);
  assert.match(request.detail, /file:3/);
  assert.equal(request.canAllow, false, "output and locations are not tool input");
  const fields = { open, destination, ask: request.id };
  assert.equal((await wrist.ask("respond", { ...fields, allow: true })).result, "failed");
  assert.equal((await wrist.ask("respond", { ...fields, allow: false })).result, "ok");
  await wrist.shows((view) => view.detail?.messages.at(-1)?.text === "Permission: deny");
});

test("a watch answers a command and a question once and refuses a stale one", async (t) => {
  const host = await startPhoneHost();
  t.after(host.stop);
  const open = await createThread(t, host.desktop, "Saved");
  await ready(t, host, open);
  const wrist = watch(t, host);
  const destination = (await wrist.ask("sync", { open })).detail!.destination;
  await wrist.ask("send", { open, destination, text: "approval" });
  const { detail } = await wrist.shows((view) => view.detail?.ask);
  assert.equal(detail?.status, "waiting");
  assert.equal(detail.canSend, false);
  assert.equal(detail.ask?.title, "Read index.html");
  assert.match(detail.ask.detail, /index\.html/);
  assert.ok(detail.ask.canAllow);
  const list = await wrist.ask("sync");
  assert.equal(list.threads[0]?.id, open, "a waiting conversation comes first");
  const allowed = await wrist.ask("respond", {
    open,
    destination,
    ask: detail.ask.id,
    allow: true,
  });
  assert.equal(allowed.result, "ok");
  await wrist.shows((view) => view.detail?.messages.at(-1)?.text === "Permission: once");
  const again = await wrist.ask("respond", { open, destination, ask: detail.ask.id, allow: true });
  assert.equal(again.result, "failed");
  assert.match(again.note ?? "", /already answered/);

  await wrist.shows((view) => view.detail?.canSend);
  await wrist.ask("send", { open, destination, text: "approval" });
  const second = await wrist.shows((view) => view.detail?.ask);
  await wrist.ask("respond", { open, destination, ask: second.detail!.ask!.id, allow: false });
  await wrist.shows((view) => view.detail?.messages.at(-1)?.text === "Permission: deny");

  await wrist.shows((view) => view.detail?.canSend);
  await wrist.ask("send", { open, destination, text: "pick a report" });
  const question = (await wrist.shows((view) => view.detail?.ask)).detail!.ask!;
  assert.deepEqual(
    question.fields.map((field) => [field.title, field.optional, field.options?.length]),
    [
      ["Format", false, 2],
      ["Heading", true, undefined],
    ],
  );
  const wrong = await wrist.ask("answer", {
    open,
    destination,
    ask: question.id,
    values: { format: "chart" },
  });
  assert.equal(wrong.result, "failed");
  await wrist.ask("answer", { open, destination, ask: question.id, values: { format: "list" } });
  await wrist.shows(
    (view) => view.detail?.messages.at(-1)?.text === 'Report accept {"format":"list"}',
  );
});

test("a watch starts a conversation, stops it and never disconnects an idle agent", async (t) => {
  const host = await startPhoneHost();
  t.after(host.stop);
  const wrist = watch(t, host);
  const { projects } = await wrist.ask("sync");
  const root = projects[0]?.root;
  assert.ok(root);
  const before = Object.keys(phoneThreads(host.phone)).length;
  const created = await wrist.ask("create", { root, text: "wait for cancellation" });
  assert.equal(created.result, "ok");
  const open = created.detail?.id;
  assert.ok(open);
  await wrist.shows((view) => view.detail?.ask && view.detail.canStop);
  const destination = created.detail!.destination;
  const stopped = await wrist.ask("stop", { open, destination });
  assert.equal(stopped.result, "ok");
  await wrist.shows((view) => view.detail?.canSend);
  await wrist.ask("stop", { open, destination });
  await wrist.ask("sync", { open });
  assert.ok(
    !wrist.views.some((view) =>
      view.detail?.messages.some((message) => message.text === "Session disconnected."),
    ),
  );
  await t.waitFor(() => assert.equal(Object.keys(phoneThreads(host.phone)).length, before + 1));

  const scratch = await wrist.ask("create", { text: "context test scratch" });
  const row = scratch.threads.find((thread) => thread.id === scratch.detail?.id);
  assert.ok(row && !row.project);
  await wrist.shows((view) => view.detail?.messages.at(-1)?.text === "Blocks text");
});

test("revoking the phone on the computer ends watch access", async (t) => {
  const host = await startPhoneHost();
  t.after(host.stop);
  const wrist = watch(t, host);
  const open = await createThread(t, host.desktop, "Saved");
  await ready(t, host, open);
  assert.equal((await wrist.ask("sync", { open })).detail?.id, open);
  const id = host.phone.views[0].remoteAccess.id;
  assert.ok(id);
  await host.desktop.request({ type: "phones", action: "revoke", id });
  await t.waitFor(() => assert.deepEqual(wrist.closed, ["revoked"]));
  const cleared = wrist.views.at(-1)!;
  assert.equal(cleared.state, "revoked", "a connected watch clears without polling again");
  assert.equal(cleared.detail, undefined);
  assert.deepEqual(cleared.threads, []);
  assert.deepEqual(cleared.projects, []);
  const after = await wrist.ask("sync");
  assert.equal(after.state, "revoked");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { start, waitForPrompts } from "./prompt-harness.ts";

test("a dropped acknowledgement survives restart, keeps the queue paused and retries once by ticket", async (t) => {
  const w = await start(t);
  await w.enableProfiler();
  const image = { mimeType: "image/png", data: "AQID" };
  await w.request({ type: "attachImages", images: [image] });
  const { images } = await w.wait((c) => c.images?.length === 1);
  await w.submit("lose", { links: ["file:///a.md"], attachmentIds: [images[0]!.id] });
  await w.submit("next");
  const failed = await w.wait((c) => c.status === "idle" && !!c.uncertainPrompt);
  assert.equal(failed.paused, true);
  assert.ok(!("pending" in failed) || failed.pending === undefined);
  assert.equal(w.requests().length, 1);
  const timing = await w.profile();
  assert.equal(timing.turns.length, 1);
  assert.equal(timing.turns[0]?.active, false);
  assert.ok(timing.turns[0]?.flags.includes("interrupted"));
  assert.doesNotMatch(JSON.stringify(timing), /AQID|file:\/\/\/a.md/);
  await w.open();
  const { uncertainPrompt: ticket } = await w.wait((c) => !!c.uncertainPrompt);
  assert.deepEqual((await w.profile()).turns, timing.turns);
  assert.ok(ticket);
  assert.notEqual(ticket, failed.uncertainPrompt);
  await assert.rejects(
    w.request({ type: "retryPrompt", ticket: failed.uncertainPrompt! }),
    /decision/,
  );
  await assert.rejects(w.resume(), /Resolve/);
  await w.request({ type: "connect" });
  await w.wait((c) => c.status === "ready");
  assert.equal(w.requests().length, 1);
  const other = await w.otherViewer();
  try {
    assert.equal(other.ticket, ticket);
    assert.ok(other.ticket);
    await w.request({ type: "retryPrompt", ticket });
    await assert.rejects(other.request({ type: "retryPrompt", ticket: other.ticket }), /decision/);
  } finally {
    other.close();
  }
  await w.wait((c) => !c.uncertainPrompt && w.users()[0]?.[0] === "user-1");
  const [first, second] = w.requests();
  assert.deepEqual(first, second);
  assert.equal(first.sessionId, "root");
  assert.deepEqual(first.prompt[1], { type: "image", ...image });
  assert.equal(first.prompt[2].uri, "file:///a.md");
  assert.deepEqual(w.users(), [["user-1", "lose"]]);
  const after = await w.wait((c) => c.status === "idle");
  assert.equal(after.paused, true);
  assert.equal(after.queue[0]?.text, "next");
  assert.equal(w.requests().length, 2);
});
test("a handoff retry preserves its exact history and accepts the new session's reused ID", async (t) => {
  const w = await start(t);
  await w.submit("original");
  await w.wait((c) => c.canHandoff);
  await w.request({ type: "handoff", from: "claude", provider: "codex" });
  await w.wait((c) => c.status === "ready" && w.provider() === "codex");
  await w.submit("lose");
  const failed = await w.wait((c) => c.uncertainPrompt);
  assert.equal(failed.canHandoff, false);
  await assert.rejects(
    w.request({ type: "handoff", from: "codex", provider: "claude" }),
    /pending/,
  );
  await w.open();
  const { uncertainPrompt: ticket } = await w.wait((c) => c.uncertainPrompt);
  assert.ok(ticket);
  assert.equal(w.requests(".codex").length, 1);
  await w.request({ type: "retryPrompt", ticket });
  await w.wait((c) => !c.uncertainPrompt && w.users()[1]?.[0] === "user-1");
  const [first, retry] = w.requests(".codex");
  assert.deepEqual(first, retry);
  assert.match(first.prompt[0].text, /original/);
  assert.equal(first.prompt[1].text, "lose");
  assert.deepEqual(w.users(), [
    ["user-1", "original"],
    ["user-1", "lose"],
  ]);
  await w.wait((c) => c.status === "idle");
  await w.submit("follow-up");
  await w.wait((c) => c.status === "ready" && w.users().length === 3);
  assert.deepEqual(w.requests(".codex")[2].prompt, [{ type: "text", text: "follow-up" }]);
});

test("quota recovery keeps the queue, attachments and newer drafts separate", async (t) => {
  const w = await start(t);
  const release = w.hold("prompt");
  await w.request({ type: "attachImages", images: [{ mimeType: "image/png", data: "AQID" }] });
  const { images } = await w.wait((c) => c.images?.length === 1);
  await w.submit("quota switch", { attachmentIds: [images[0]!.id] });
  await w.submit("next");
  await w.request({ type: "setDraft", draft: "Later draft" });
  release();
  await w.wait((c) => c.paused && w.pause());
  const ticket = w.pause()!.id;
  const stale = await w.otherViewer();
  await w.request({ type: "resumeQuota", ticket });
  await w.wait((c) => c.status === "ready" && w.users()[0]?.[0]);
  await assert.rejects(stale.request({ type: "resumeQuota", ticket }), /no longer/);
  stale.close();
  const [first, second] = w.requests();
  assert.deepEqual(second.prompt, first.prompt);
  assert.match(JSON.stringify(second.prompt), /AQID/);
  assert.notEqual(second.idempotencyKey, first.idempotencyKey);
  const viewer = await w.otherViewer();
  assert.equal(viewer.initial.threads[viewer.initial.selected]?.draft, "Later draft");
  assert.equal(viewer.initial.chat.paused, true);
  assert.equal(viewer.initial.outbox.queue[0]?.text, "next");
  viewer.close();
  assert.equal(w.requests().length, 2);
});

test("quota rejection waits for consent and resumes once after restart", async (t) => {
  const w = await start(t);
  await w.submit("quota rejected");
  await w.wait(() => w.entries().some((e) => e.type === "notice"));
  const pause = w.pause();
  assert.ok(pause?.resetAt);
  assert.equal(pause.scheduled, false, "Wait for consent before scheduling quota recovery");
  assert.doesNotMatch(JSON.stringify(w.entries()), /private quota detail/);
  const other = await w.otherViewer();
  assert.equal(other.initial.threads[other.initial.selected]?.waiting, true);
  const schedule = { type: "scheduleQuotaResume", ticket: pause.id } as const;
  await other.request(schedule);
  await w.wait(() => w.pause()?.scheduled);
  assert.equal(w.waiting(), false, "A scheduled retry no longer needs a decision");
  other.close();
  await w.open();
  assert.equal(w.pause()?.scheduled, true);
  assert.equal(w.requests().length, 1);
  await w.wait((c) => c.status === "ready" && w.users()[0]?.[0]);
  assert.ok(Date.now() >= pause.resetAt);
  assert.deepEqual(
    w.requests().map((p) => p.prompt[0].text),
    ["quota rejected", "quota rejected"],
  );
  assert.equal(w.users().length, 1);
  await assert.rejects(w.request(schedule), /no longer/);
});

test("a message from the watch replaces a scheduled retry but waits behind the queue", async (t) => {
  const w = await start(t);
  await w.submit("quota switch");
  await w.wait(() => w.pause());
  await w.request({ type: "scheduleQuotaResume", ticket: w.pause()!.id });
  await w.wait(() => w.pause()?.scheduled);
  await w.request({
    type: "sendIndependent",
    expectedProvider: "claude",
    text: "Take the short route",
  });
  await w.wait((c) => c.status === "ready" && !w.pause() && w.requests().length === 2);
  assert.equal(w.requests()[1].prompt.at(-1).text, "Take the short route");

  const queued = await start(t);
  const release = queued.hold("prompt");
  await queued.submit("quota switch");
  await queued.submit("next");
  release();
  await queued.wait((c) => c.paused && queued.pause());
  await queued.request({
    type: "sendIndependent",
    expectedProvider: "claude",
    text: "Take the short route",
  });
  const { queue } = await queued.wait((c) => c.queue.length === 2);
  assert.deepEqual(
    queue.map((item) => item.text),
    ["next", "Take the short route"],
  );
  assert.ok(queued.pause());
  assert.equal(queued.requests().length, 1);
});

test("an accepted quota interruption continues without replaying the original", async (t) => {
  const w = await start(t);
  await w.submit("quota started");
  await w.wait(() => w.pause());
  const ticket = w.pause()!.id;
  await w.request({ type: "resumeQuota", ticket });
  await w.wait((c) => c.status === "ready" && w.users().length === 2);
  assert.match(w.requests()[1].prompt[0].text, /continue the unfinished request/);
  await assert.rejects(w.request({ type: "resumeQuota", ticket }), /no longer/);
});

test("v1 quota without a valid reset can be dismissed but never scheduled", async (t) => {
  const w = await start(t);
  w.hold("v1");
  await w.submit("quota unknown");
  await w.wait(() => w.pause());
  const history = () => w.entries().filter((e) => e.type === "notice" && e.quotaDecision);
  assert.equal(history().length, 1);
  const ticket = w.pause()!.id;
  await assert.rejects(w.request({ type: "scheduleQuotaResume", ticket }), /reset/);
  assert.equal(w.waiting(), true);
  await w.request({ type: "dismissQuota", ticket });
  await w.open();
  assert.ok(!w.pause());
  assert.equal(w.waiting(), false, "A dismissed limit does not ask again after restart");
  assert.equal(history().length, 1, "Recovery keeps the historical event");
  assert.equal(w.requests().length, 1);
});

test("quota choices expire on model change and archive", async (t) => {
  const w = await start(t);
  w.hold("models");
  await w.submit("quota switch");
  await w.wait(() => w.pause());
  const ticket = w.pause()!.id;
  const other = await w.otherViewer();
  await other.request({ type: "setOption", configId: "model", value: "plus" });
  await w.wait((c) => c.options.some((o) => o.value === "plus"));
  await assert.rejects(w.request({ type: "resumeQuota", ticket }), /no longer/);
  assert.equal(w.requests().length, 1);
  await w.request({ type: "scheduleQuotaResume", ticket: w.pause()!.id });
  await w.wait(() => w.pause()?.scheduled);
  other.close();
  const { initial, close } = await w.otherViewer();
  close();
  await w.request({
    type: "setArchived",
    archived: true,
    review: (
      await w.command({
        type: "threadImpact",
        threadId: initial.selected,
        archive: true,
      })
    ).review,
  });
  await w.open(initial.selected);
  const archived = await w.otherViewer(initial.selected);
  assert.equal(archived.initial.threads[initial.selected]?.archived, true);
  assert.ok(!archived.initial.threads[initial.selected]?.quotaPause);
  archived.close();
});

test("v1 quota recovery includes the task in a progress check", async (t) => {
  const w = await start(t);
  w.hold("v1");
  await w.submit("quota unknown");
  await w.wait(() => w.pause());
  await w.request({ type: "resumeQuota", ticket: w.pause()!.id });
  await w.wait((c) => c.status === "ready" && w.users().length === 2);
  assert.match(w.requests()[1].prompt[0].text, /Avoid repeating.*[\s\S]*quota unknown/);
});

test("dismissing a rejected quota handoff keeps history for the next send", async (t) => {
  const w = await start(t);
  await w.submit("original");
  await w.wait((c) => c.canHandoff);
  await w.request({ type: "handoff", from: "claude", provider: "codex" });
  await w.wait((c) => c.status === "ready" && w.provider() === "codex");
  await w.submit("quota switch");
  await w.wait(() => w.pause());
  await w.request({ type: "dismissQuota", ticket: w.pause()!.id });
  await w.submit("follow-up");
  await w.wait((c) => c.status === "ready" && w.users().length === 3);
  assert.match(w.requests(".codex")[1].prompt[0].text, /original/);
});

test("a rejected first quota handoff sends history only on the retry", async (t) => {
  const w = await start(t);
  await w.submit("original");
  await w.wait((c) => c.canHandoff);
  await w.request({ type: "handoff", from: "claude", provider: "codex" });
  await w.wait((c) => c.status === "ready" && w.provider() === "codex");
  await w.submit("quota switch");
  await w.wait(() => w.pause());
  await w.request({ type: "resumeQuota", ticket: w.pause()!.id });
  await w.wait((c) => c.status === "ready" && w.users()[1]?.[0]);
  const [first, retry] = w.requests(".codex");
  assert.deepEqual(first.prompt, retry.prompt);
  assert.match(retry.prompt[0].text, /original/);
  await w.submit("follow-up");
  await w.wait((c) => c.status === "ready" && w.users().length === 3);
  assert.deepEqual(w.requests(".codex")[2].prompt, [{ type: "text", text: "follow-up" }]);
});

test("quota handoff requires a fresh decision and sends history once", async (t) => {
  const w = await start(t);
  await w.submit("quota started");
  await w.wait((c) => c.canHandoff && w.pause());
  const ticket = w.pause()!.id;
  await w.request({ type: "handoff", from: "claude", provider: "codex" });
  await w.wait((c) => c.status === "ready" && w.provider() === "codex");
  assert.equal(w.requests(".codex").length, 0);
  await assert.rejects(w.request({ type: "resumeQuota", ticket }), /no longer/);
  await w.request({ type: "resumeQuota", ticket: w.pause()!.id });
  await w.wait((c) => c.status === "ready" && w.users().length === 2);
  assert.match(w.requests(".codex")[0].prompt[0].text, /quota started/);
  await w.submit("new request");
  await w.wait((c) => c.status === "ready" && w.users().length === 3);
  assert.deepEqual(w.requests(".codex")[1].prompt, [{ type: "text", text: "new request" }]);
});

test("confirmed rejection is never offered for retry", async (t) => {
  const w = await start(t);
  await w.enableProfiler();
  await w.submit("reject");
  const failed = await w.wait((c) => c.status === "idle" && w.users().length === 1);
  assert.ok(!failed.uncertainPrompt);
  assert.doesNotMatch(JSON.stringify(w.entries()), /private rejection detail/);
  assert.deepEqual((await w.profile()).turns, []);
  await w.open();
  await w.request({ type: "connect" });
  const connected = await w.wait((c) => c.status === "ready");
  assert.ok(!connected.uncertainPrompt);
  assert.doesNotMatch(JSON.stringify(w.entries()), /private rejection detail/);
  assert.ok(w.entries().some((e) => e.type === "notice" && e.text.includes("(error -32602)")));
  assert.deepEqual((await w.profile()).turns, []);
  assert.equal(w.requests().length, 1);
});
test("a malformed acknowledgement never invents an ID, and dismissing it survives restart", async (t) => {
  const w = await start(t);
  await w.submit("malformed");
  const { uncertainPrompt: ticket } = await w.wait(
    (c) => c.status === "idle" && !!c.uncertainPrompt,
  );
  assert.ok(ticket);
  assert.deepEqual(w.users(), [[undefined, "malformed"]]);
  await w.request({ type: "dismissPrompt", ticket });
  await assert.rejects(w.request({ type: "retryPrompt", ticket }), /decision/);
  await w.open();
  await w.request({ type: "connect" });
  const chat = await w.wait((c) => c.status === "ready");
  assert.ok(!chat.uncertainPrompt);
  assert.equal(w.requests().length, 1);
});
test("a retry cannot fall through to ACP v1 on reconnect", async (t) => {
  const w = await start(t);
  await w.enableProfiler();
  await w.submit("downgrade");
  const { uncertainPrompt: ticket } = await w.wait(
    (c) => c.status === "idle" && !!c.uncertainPrompt,
  );
  assert.ok(ticket);
  const { turns } = await w.profile();
  assert.equal(turns.length, 1);
  await w.request({ type: "retryPrompt", ticket });
  await w.wait((c) => c.status === "idle" && c.uncertainPrompt && c.uncertainPrompt !== ticket);
  assert.deepEqual((await w.profile()).turns, turns);
  await w.open();
  assert.deepEqual((await w.profile()).turns, turns);
  assert.equal(w.requests().length, 1);
  assert.deepEqual(w.users(), [[undefined, "downgrade"]]);
});

test("dismissal preserves prompts queued while reconnect is starting until explicit resume", async (t) => {
  const w = await start(t);
  await w.submit("lose");
  const { uncertainPrompt: ticket } = await w.wait((c) => !!c.uncertainPrompt);
  assert.ok(ticket);
  const release = w.hold("resume");
  await w.request({ type: "connect" });
  await w.submit("queued while checking");
  await w.wait((c) => c.status === "starting" && c.queue.length === 1);
  release();
  await w.wait((c) => c.status === "ready");
  await w.request({ type: "dismissPrompt", ticket });
  const after = await w.wait((c) => !c.uncertainPrompt);
  assert.equal(after.paused, true);
  await w.submit("later");
  const queued = await w.wait((c) => c.queue.length === 2);
  assert.deepEqual(
    queued.queue.map((p) => p.text),
    ["queued while checking", "later"],
  );
  assert.equal(w.requests().length, 1);
  await w.resume();
  await w.wait((c) => c.status === "ready" && c.queue.length === 0);
  assert.deepEqual(
    w.requests().map((r) => r.prompt[0].text),
    ["lose", "queued while checking", "later"],
  );
});

test("submissions while retrying stay paused even when the retry starts and finishes a turn", async (t) => {
  const w = await start(t);
  await w.submit("retry");
  const { uncertainPrompt: ticket } = await w.wait((c) => !!c.uncertainPrompt);
  assert.ok(ticket);
  const release = w.hold("prompt");
  await w.request({ type: "retryPrompt", ticket });
  await waitForPrompts(t, w, ["retry", "retry"]);
  await w.submit("wait for me");
  const during = await w.wait((c) => c.status === "working" && c.queue.length === 1);
  release();
  assert.equal(during.paused, true);
  const done = await w.wait((c) => c.status === "ready");
  assert.equal(done.paused, true);
  assert.equal(done.queue.length, 1);
  assert.equal(w.requests().length, 2);
});

test("submissions during an ordinary acknowledgement wait run in order", async (t) => {
  const w = await start(t);
  const release = w.hold("prompt");
  await w.submit("first");
  await waitForPrompts(t, w, ["first"]);
  await w.submit("second");
  const during = await w.wait((c) => c.status === "working" && c.queue.length === 1);
  assert.equal(during.queue[0]?.text, "second");
  assert.equal(w.requests().length, 1);
  release();
  assert.equal(during.paused, false);
  await w.wait((c) => c.status === "ready" && c.queue.length === 0);
  assert.deepEqual(
    w.requests().map((r) => r.prompt[0].text),
    ["first", "second"],
  );
});

test("legacy import preserves history, attachments and queue without trusting a pending receipt", async (t) => {
  const w = await start(t);
  await w.enableProfiler();
  const id = crypto.randomUUID();
  const images = [{ mimeType: "text/plain", data: "YQ==" }];
  const queue = [{ id: "legacy", text: "wait" }];
  const pending = { key: "forged", position: 0, session: "root", digest: Array(32).fill(0) };
  await w.command({
    type: "importThread",
    data: {
      thread: {
        id,
        workspace: w.workspace,
        provider: "claude",
        sessionId: "root",
        title: "Legacy",
      },
      entries: [{ threadId: id, position: 0, type: "user", text: "preserve" }],
      outbox: { id, queue, images, pending },
      usage: [],
    },
  });
  const other = await w.otherViewer(id);
  try {
    assert.ok(!other.ticket);
  } finally {
    other.close();
  }
  await w.open(id);
  const chat = await w.wait((c) => c.queue.length === 1);
  assert.ok(!chat.uncertainPrompt);
  assert.deepEqual(chat.queue, queue);
  assert.equal(chat.paused, true);
  assert.ok(chat.images[0]?.id);
  assert.deepEqual(chat.images, [{ ...images[0], id: chat.images[0].id }]);
  assert.deepEqual(w.users(), [[undefined, "preserve"]]);
  assert.deepEqual((await w.profile()).turns, [], "legacy entries have no measured activity");
});

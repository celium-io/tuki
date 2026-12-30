import assert from "node:assert/strict";
import { test } from "node:test";
import { start, type Harness, answers } from "./prompt-harness.ts";

const rewind = { type: "rewindThread", cursorId: "c" } as const;
const expectedRewind = [{ version: 2, params: { sessionId: "root", cursorId: "c" } }];

for (const unsolicited of [false, true]) {
  test("ACP v1 retains fork and rejects rewind, unsolicited=" + unsolicited, async (t) => {
    const w = await start(t);
    w.hold("v1");
    if (unsolicited) w.hold("unsolicited");
    await w.submit("checkpoint");
    const chat = await w.wait(
      (c) => c.status === "ready" && w.users().length === 1 && c.cursors?.length,
    );
    assert.deepEqual(w.requests(".init")[0].cursors, {});
    assert.equal(w.requests(".init")[0].rewind, undefined);
    assert.deepEqual(
      chat.cursors!.map((c) => [c.cursorId, c.fork, c.rewind]),
      [
        ["c", true, false],
        ["later", true, false],
      ],
    );
    await assert.rejects(w.request(rewind), /unavailable/);
    assert.deepEqual(w.requests(".rewinds"), []);
    assert.deepEqual(answers(w.entries()), ["Saved answer", "Later answer"]);
    await w.open();
    assert.deepEqual(answers(w.entries()), ["Saved answer", "Later answer"]);
  });
}

async function importCheckpoints(w: Harness) {
  await w.enableProfiler();
  await w.submit("checkpoint");
  await w.wait((c) => c.status === "ready" && c.cursors?.length === 2);
  await w.request({ type: "listSessions", cursor: null });
  const { listing } = await w.wait((c) => c.listing?.sessions[0]?.sessionId === "other");
  assert.ok(listing);
  await w.request({ type: "importSession", sessionId: "other", listingId: listing.requestId });
  const chat = await w.wait((c) => c.cursors?.some((point) => point.cursorId === "live"));
  assert.ok(chat.cursors);
  assert.deepEqual((await w.profile()).turns, [], "replay has no measured activity");
  return { ...chat, cursors: chat.cursors };
}

test("ACP v1 replay accepts fork checkpoints only after the load response", async (t) => {
  const w = await start(t);
  w.hold("v1");
  const chat = await importCheckpoints(w);
  assert.deepEqual(
    chat.cursors.map((c) => [c.cursorId, c.fork, c.rewind]),
    [["live", true, false]],
  );
  assert.deepEqual(answers(w.entries()), ["Saved answer", "Later answer"]);
  await assert.rejects(w.request({ type: "forkThread", cursorId: "c" }), /fork|unavailable/i);
  await assert.rejects(w.request({ ...rewind, cursorId: "live" }), /unavailable/);
});

test("ACP v2 replay restores current checkpoints without replaying a rewind", async (t) => {
  const w = await start(t);
  const chat = await importCheckpoints(w);
  const restored = chat.cursors.find((p) => p.cursorId === "c");
  assert.equal(restored?.rewind, true, "the imported checkpoint supports rewind");
  assert.equal(restored.fork, true);
  assert.ok(!chat.cursors.some((p) => p.cursorId === "patch"));
  assert.ok(!w.entries().some((e: { type: string }) => e.type === "cursor"));
  assert.deepEqual(answers(w.entries()), ["Saved answer", "Later answer"]);
  for (const cursorId of ["missing", "patch"]) {
    await assert.rejects(w.request({ ...rewind, cursorId }), /unavailable/);
    await assert.rejects(w.request({ type: "forkThread", cursorId }), /fork|unavailable/i);
  }
  const viewer = await w.otherViewer();
  const { selected } = viewer.initial;
  try {
    assert.equal(viewer.initial.threads[selected]?.canFork, true);
    assert.deepEqual(viewer.initial.chat.cursors, chat.cursors);
    await viewer.request(rewind);
  } finally {
    viewer.close();
  }
  await w.wait((c) => c.status === "ready" && !c.cursors?.length);
  assert.deepEqual(w.requests(".rewinds"), [
    { version: 2, params: { sessionId: "other", cursorId: "c" } },
  ]);
  assert.deepEqual(answers(w.entries()), ["Saved answer"]);
  await w.open(selected);
  assert.deepEqual(answers(w.entries()), ["Saved answer"]);
  await assert.rejects(w.request(rewind), /unavailable/);
});

test("ACP v2 replay checkpoints expire on ordinary reconnect", async (t) => {
  const w = await start(t);
  const chat = await importCheckpoints(w);
  assert.equal(chat.cursors.find((c) => c.cursorId === "c")?.fork, true);
  await w.request({ type: "disconnect" });
  await w.wait((c) => c.status === "idle");
  await w.request({ type: "connect" });
  const resumed = await w.wait((c) => c.status === "ready");
  assert.ok(!resumed.cursors?.length);
  assert.deepEqual(answers(w.entries()), ["Saved answer", "Later answer"]);
  await assert.rejects(w.request(rewind), /unavailable/);
  await assert.rejects(w.request({ type: "forkThread", cursorId: "live" }), /fork|unavailable/i);
  assert.deepEqual(w.requests(".rewinds"), []);
});

test("ACP v2 keeps a subagent's checkpoints out of the thread that started it", async (t) => {
  const w = await start(t);
  w.hold("child");
  await w.submit("checkpoint");
  const chat = await w.wait((c) => c.status === "ready" && c.cursors?.length);
  assert.deepEqual(
    chat.cursors!.map((c) => c.cursorId),
    ["c", "later"],
  );
  assert.deepEqual(answers(w.entries()), ["Saved answer", "Later answer"]);
  const worker = w.entries().find((e) => e.type === "subagent");
  assert.ok(worker?.type === "subagent");
  assert.deepEqual(
    worker.messages?.map((m) => m.text),
    ["Worker answer"],
  );
  await assert.rejects(w.request({ ...rewind, cursorId: "worker-point" }), /unavailable/);
  assert.deepEqual(w.requests(".rewinds"), []);
});

test("ACP v2 automatically applies a queued model after rewind", async (t) => {
  const w = await start(t);
  w.hold("models");
  await w.submit("checkpoint");
  await w.wait((c) => c.status === "ready" && c.cursors?.length === 2);
  const nextModel = { model: "plus" };
  await w.request({
    type: "setNextModel",
    provider: "claude",
    sessionId: "root",
    selection: nextModel,
  });
  await w.wait((c) => c.nextModel?.model === "plus");
  const releaseRewind = w.hold("rewind");
  const releaseSettings = w.hold("settings-hold");
  await w.request(rewind);
  await w.wait((c) => c.status === "rewinding");
  await w.submit("follow-up", { nextModel });
  await w.wait((c) => c.queue.at(-1)?.text === "follow-up");
  releaseRewind();
  const after = await w.wait((c) => c.status !== "rewinding");
  assert.ok(after.applyingModel, "Resume model selection on the rewind receipt");
  await t.waitFor(
    () =>
      assert.deepEqual(w.requests(".settings"), [
        { sessionId: "root", configId: "model", type: "id", value: "plus" },
      ]),
    { timeout: 15000 },
  );
  assert.equal(w.requests().length, 1);
  releaseSettings();
  await w.wait((c) => c.status === "ready" && c.queue.length === 0);
  assert.deepEqual(
    w.requests().map((p) => p.prompt[0].text),
    ["checkpoint", "follow-up"],
  );
});

for (const outcome of ["success", "denied", "storage", "follow-up storage", "paused"]) {
  test("ACP v2 queued follow-up during rewind, " + outcome, async (t) => {
    const w = await start(t);
    await w.submit("checkpoint");
    await w.wait((c) => c.status === "ready" && c.cursors?.length === 2);
    const sent = ["checkpoint"];
    if (outcome === "paused") {
      await w.submit("inspect");
      await w.wait((c) => c.status === "working" && w.users()[1]?.[0] === "user-2");
      sent.push("inspect");
      await w.submit("paused earlier");
      await w.request({ type: "stop" });
      await w.wait((c) => c.status === "ready" && c.paused && c.queue.length === 1);
    }
    if (outcome === "denied") w.hold("deny");
    if (outcome === "storage")
      w.sql(`CREATE TRIGGER reject_rewind BEFORE DELETE ON entries
             BEGIN SELECT RAISE(ABORT, 'private rewind write'); END;`);
    if (outcome === "follow-up storage")
      w.sql(`CREATE TRIGGER reject_follow_up BEFORE INSERT ON entries
             WHEN json_extract(NEW.data, '$.text') = 'follow-up'
             BEGIN SELECT RAISE(ABORT, 'private follow-up write'); END;`);
    const release = w.hold("rewind");
    await w.request(rewind);
    await t.waitFor(() => assert.deepEqual(w.requests(".rewinds"), expectedRewind), {
      timeout: 15000,
    });
    const other = await w.otherViewer();
    try {
      await other.request({ type: "submit", text: "follow-up" });
    } finally {
      other.close();
    }
    const held = await w.wait((c) => c.queue.at(-1)?.text === "follow-up");
    assert.equal(held.status, "rewinding");
    assert.equal(held.paused, outcome === "paused");
    assert.deepEqual(
      w.requests().map((p) => p.prompt[0].text),
      sent,
    );
    release();
    const done = await w.wait(
      (c) => c.status !== "rewinding" && (outcome !== "success" || c.status === "ready"),
    );
    const failed = outcome === "denied" || outcome === "storage";
    assert.equal(done.status, failed || outcome === "follow-up storage" ? "idle" : "ready");
    if (failed) assert.match(w.entries().at(-1)?.text ?? "", /rewind|rewound/i);
    if (outcome === "follow-up storage") {
      assert.match(w.entries().at(-1)?.text ?? "", /resume the queue/i);
      assert.deepEqual(w.users(), [["user-1", "checkpoint"]]);
      w.sql("DROP TRIGGER reject_follow_up");
    }
    assert.deepEqual(
      answers(w.entries()),
      failed ? ["Saved answer", "Later answer"] : ["Saved answer"],
    );
    const queued = outcome === "success" ? [] : held.queue;
    assert.deepEqual(done.queue, queued, "only a successful rewind drains an unpaused queue");
    assert.equal(done.paused, outcome !== "success");
    if (outcome === "success") sent.push("follow-up");
    assert.deepEqual(
      w.requests().map((p) => p.prompt[0].text),
      sent,
    );
    await w.crash();
    await w.open();
    const reopened = await w.wait((c) => c.status === "idle");
    assert.deepEqual(reopened.queue, queued);
    assert.equal(reopened.paused, outcome !== "success");
    if (queued.length) {
      await w.request({ type: "resumeQueue", revision: reopened.queueRevision! });
      await w.wait((c) => c.status === "ready" && c.queue.length === 0);
    }
    assert.deepEqual(
      w.requests().map((p) => p.prompt[0].text),
      [...sent, ...queued.map((p) => p.text)],
    );
    assert.equal(w.users().filter(([, text]) => text === "follow-up").length, 1);
  });
}

test("a committed ACP v2 rewind keeps the agent connected without a second write", async (t) => {
  const w = await start(t);
  await w.enableProfiler();
  w.hold("rewind-tool");
  await w.submit("checkpoint");
  await w.wait((c) => c.status === "ready" && c.cursors?.length === 2);
  const original = (await w.profile()).turns[0]!;
  const removed = w.entries().find((entry) => entry.messageId === "later")!.position;
  const kept = w.entries().find((entry) => entry.id === "check")!.position;
  const detail = await w.profile(original.id);
  assert.deepEqual(detail.toolTitles, { [kept]: "Check files" });
  assert.ok(detail.turns[0]?.spans?.some((s) => s.entry === removed));
  w.sql(`CREATE TRIGGER reject_duplicate_save BEFORE UPDATE ON threads
         WHEN NOT EXISTS (SELECT 1 FROM entries WHERE json_extract(data, '$.messageId') = 'later')
         BEGIN SELECT RAISE(ABORT, 'duplicate write'); END;`);
  await w.request(rewind);
  await w.wait((c) => c.status === "ready" && !c.cursors?.length);
  w.sql("DROP TRIGGER reject_duplicate_save");
  await w.submit("after");
  await w.wait((c) => c.status === "ready" && w.users().length === 2);
  assert.deepEqual(answers(w.entries()), ["Saved answer"]);
  assert.deepEqual(w.users(), [
    ["user-1", "checkpoint"],
    ["user-2", "after"],
  ]);
  await w.open();
  const turns = (await w.profile()).turns;
  assert.deepEqual(
    turns.map((turn) => [turn.prompt, turn.rewound]),
    [
      ["after", false],
      [null, true],
    ],
  );
  const afterRewind = await w.profile(original.id);
  assert.ok(w.entries().some((entry) => entry.position === kept && entry.id === "check"));
  assert.ok(!("toolTitles" in afterRewind));
  const rewound = afterRewind.turns[0]!;
  assert.equal(rewound.durationMs, original.durationMs);
  assert.ok(rewound.spans?.every((s) => s.entry !== removed));
});

for (const position of ["before", "after"]) {
  test("ACP v2 rewind keeps the plan and stops " + position + " the matching answer", async (t) => {
    const w = await start(t);
    w.hold("shared-id");
    if (position === "before") w.hold("before");
    await w.submit("checkpoint");
    await w.wait((c) => c.status === "ready" && c.cursors?.length === 2);
    const history = () =>
      w
        .entries()
        .filter((e) => e.messageId === "c" || e.id === "plan:steps")
        .map((e) => e.text);
    const original = ["Earlier thought", "Saved answer", "Current plan"];
    assert.deepEqual(history(), original);
    const retained = position === "before" ? ["Earlier thought", "Current plan"] : original;
    await w.request(rewind);
    await w.wait((c) => c.status === "ready" && !c.cursors?.length);
    assert.deepEqual(history(), retained);
    assert.ok(!w.entries().some((e) => e.messageId === "later"));
    await w.open();
    assert.deepEqual(history(), retained);
    assert.ok(!w.entries().some((e) => e.messageId === "later"));
  });
}

for (const drop of [true, false]) {
  test("ACP v2 applies a rewind before the reply, lost=" + drop, async (t) => {
    const w = await start(t);
    await w.submit("checkpoint");
    await w.wait((c) => c.status === "ready" && c.cursors?.length === 2);
    const release = w.hold("receipt");
    if (drop) w.hold("drop-reply");
    await w.request(rewind);
    try {
      await t.waitFor(() => assert.equal(w.requests(".updated").length, 1), { timeout: 15000 });
      await t.waitFor(() => assert.deepEqual(answers(w.entries()), ["Saved answer"]), {
        timeout: 5000,
      });
      await w.submit("queued");
      const held = await w.wait((c) => c.queue[0]?.text === "queued");
      assert.equal(held.status, "rewinding");
      assert.equal(w.requests().length, 1);
    } finally {
      release();
    }
    const done = await w.wait((c) => c.status === (drop ? "idle" : "ready"));
    assert.equal(done.paused, drop);
    if (drop) assert.match(w.entries().at(-1)?.text ?? "", /rewind|disconnect/i);
    await w.crash();
    await w.open();
    assert.deepEqual(answers(w.entries()), ["Saved answer"]);
    const state = await w.wait((c) => c.status === "idle");
    assert.deepEqual(
      state.queue.map((p) => p.text),
      drop ? ["queued"] : [],
    );
    assert.deepEqual(
      w.requests().map((p) => p.prompt[0].text),
      drop ? ["checkpoint"] : ["checkpoint", "queued"],
    );
  });
}

for (const forkOnly of [false, true]) {
  test("a live ACP v2 agent-initiated rewind, fork only=" + forkOnly, async (t) => {
    const w = await start(t);
    if (forkOnly) w.hold("fork-only");
    await w.submit("checkpoint");
    const chat = await w.wait((c) => c.status === "ready" && c.cursors?.length === 2);
    assert.equal(chat.cursors?.find((c) => c.cursorId === "c")?.rewind, !forkOnly);
    if (forkOnly) await assert.rejects(w.request(rewind), /unavailable/);
    assert.deepEqual(answers(w.entries()), ["Saved answer", "Later answer"]);
    w.hold("remote");
    await w.request({ type: "listSessions", cursor: null });
    const result = await w.wait((c) => !c.cursors?.length);
    assert.deepEqual(answers(w.entries()), ["Saved answer"]);
    assert.equal(result.status, "ready");
    await w.wait((c) => c.listing?.sessions[0]?.sessionId === "other");
    await w.open();
    assert.deepEqual(answers(w.entries()), ["Saved answer"]);
    assert.deepEqual(w.requests(".rewinds"), []);
  });
}

for (const failure of [
  "none",
  "storage",
  "storage-ignored",
  "storage-offline",
  "deny",
  "mismatch",
  "missing",
  "wrong-owner",
  "late",
]) {
  test("ACP v2 rewind across viewers and restart, fault=" + failure, async (t) => {
    const w = await start(t);
    await w.submit("checkpoint");
    await w.wait((c) => c.status === "ready" && c.cursors?.length === 2);
    assert.deepEqual(answers(w.entries()), ["Saved answer", "Later answer"]);
    if (failure === "storage-ignored")
      w.sql(`CREATE TRIGGER skip_rewind BEFORE DELETE ON entries
             BEGIN SELECT RAISE(IGNORE); END;`);
    else if (failure.startsWith("storage"))
      w.sql(`CREATE TRIGGER reject_rewind BEFORE DELETE ON entries
             BEGIN SELECT RAISE(ABORT, 'private rewind write'); END;`);
    else if (failure !== "none") w.hold(failure);
    if (failure === "storage-offline")
      w.sql(`CREATE TRIGGER reject_notice BEFORE INSERT ON entries
             BEGIN SELECT RAISE(ABORT, 'private rewind notice'); END;`);
    const release = w.hold("rewind");
    const other = await w.otherViewer();
    try {
      await other.request(rewind);
      await w.wait((c) => c.status === "rewinding");
      await assert.rejects(w.request(rewind), /unavailable/);
      assert.deepEqual(answers(w.entries()), ["Saved answer", "Later answer"]);
      release();
      await t.waitFor(() => assert.deepEqual(w.requests(".rewinds"), expectedRewind), {
        timeout: 15000,
      });
      const expected = failure === "none" ? ["Saved answer"] : ["Saved answer", "Later answer"];
      const status = failure === "none" ? "ready" : "idle";
      const chat = await w.wait((c) => c.status !== "rewinding");
      assert.equal(chat.status, status);
      assert.deepEqual(answers(w.entries()), expected, "rewind publishes only committed history");
      assert.ok(!chat.cursors?.length);
      if (failure !== "none") {
        assert.match(w.entries().at(-1)?.text ?? "", /rewind|rewound/i);
        assert.doesNotMatch(JSON.stringify(w.entries()), /private rewind/);
        if (failure.startsWith("storage"))
          assert.match(w.entries().at(-1)?.text ?? "", /could not save/);
      }
      await assert.rejects(other.request(rewind), /unavailable/);
      const fresh = await w.otherViewer();
      fresh.close();
      assert.equal(fresh.initial.chat.status, status);
      assert.deepEqual(answers(fresh.initial.entries.changed.map(([, entry]) => entry)), expected);
      await w.crash();
      await w.open();
      assert.deepEqual(answers(w.entries()), expected);
      if (failure === "storage") assert.match(w.entries().at(-1)?.text ?? "", /could not save/);
      assert.deepEqual(w.requests(".rewinds"), expectedRewind);
      assert.equal(w.requests().length, 1);
    } finally {
      other.close();
    }
  });
}

test("rewind protects an uncertain prompt until the user resolves it", async (t) => {
  const w = await start(t);
  await w.submit("known");
  await w.wait((c) => c.status === "ready" && w.users().length === 1);
  await w.submit("uncertain");
  const { uncertainPrompt: ticket } = await w.wait((c) => !!c.uncertainPrompt);
  assert.ok(ticket);
  await w.request({ type: "connect" });
  await w.wait(
    (c) => c.status === "ready" && c.cursors?.some((p) => p.cursorId === "c" && p.rewind),
  );
  await assert.rejects(w.request(rewind), /Resolve the previous prompt/);
  assert.deepEqual(w.users(), [
    ["user-1", "known"],
    [undefined, "uncertain"],
  ]);
  await w.request({ type: "dismissPrompt", ticket });
  await w.request(rewind);
  await w.wait((c) => c.status === "ready" && w.users().length === 1);
  await w.open();
  assert.deepEqual(w.users(), [["user-1", "known"]]);
});

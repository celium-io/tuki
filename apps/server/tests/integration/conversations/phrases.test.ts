import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { PhraseContent, WorkspaceCommand } from "@tuki/protocol";
import {
  useServer,
  connect,
  primary,
  request,
  restartAfter,
  type RpcClient,
} from "@tuki/testing/workspace-rpc";
import { startPhoneHost } from "@tuki/testing/phone-host";

useServer();

const progress: PhraseContent = {
  slot: 1,
  text: "What have we done so far?",
  icon: "rotate-ccw-clock",
  color: "blue",
};
const review: PhraseContent = {
  slot: 3,
  text: "Review the diff",
  icon: "eye",
  color: "default",
};
const saved = async () => (await connect()).views[0].preferences.pinnedPhrases;
const enable = (labPinnedPhrases: boolean) =>
  request({ type: "preferences", changes: { labPinnedPhrases } });
const pin = (content: PhraseContent, client: RpcClient = primary) =>
  client.request({ type: "pinPhrase", content });

async function clear(t: TestContext) {
  t.after(async () => {
    await enable(true);
    for (const { id, revision } of await saved())
      await request({ type: "unpinPhrase", id, revision });
    await enable(false);
  });
}

test("viewers share phrases, reject stale edits and keep them after a reset and restart", async (t) => {
  await clear(t);
  await assert.rejects(pin(progress), /Turn on Pinned phrases in Settings.*Lab/);
  await enable(true);
  const web = await connect(undefined, true);
  await pin(review, web);
  await pin(progress);
  assert.deepEqual(
    (await saved()).map((phrase) => phrase.content),
    [progress, review],
    "Phrases follow the order of their shortcuts",
  );
  await assert.rejects(pin({ ...review, text: "Other" }), /Another phrase uses this shortcut/);
  for (const invalid of [
    { ...review, slot: 0 },
    { ...review, slot: 10 },
    { ...review, slot: 4, text: "  " },
    { ...review, slot: 4, text: "x".repeat(4001) },
    { ...review, slot: 4, icon: "" },
    { ...review, slot: 4, icon: "Bug" },
    { ...review, slot: 4, icon: "../bug" },
    { ...review, slot: 4, icon: "x".repeat(65) },
  ])
    await assert.rejects(pin(invalid));
  for (const unknown of [{ label: "Review" }, { color: "#ff0000" }])
    await assert.rejects(
      primary.requestRaw({ type: "pinPhrase", content: { ...review, slot: 4, ...unknown } }),
      /Invalid workspace command/,
    );

  const [first, neighbor] = await saved();
  assert.ok(first && neighbor);
  const target = { id: first.id, revision: first.revision };
  const moved: PhraseContent = { ...progress, slot: 2, icon: "star", color: "orange" };
  await web.request({ type: "editPhrase", ...target, content: moved });
  const stale: WorkspaceCommand[] = [
    { type: "editPhrase", ...target, content: progress },
    { type: "unpinPhrase", ...target },
  ];
  for (const command of stale) await assert.rejects(request(command), /This phrase changed/);
  const edited = await saved();
  assert.deepEqual(edited[0]?.content, moved);
  assert.deepEqual(edited[1], neighbor, "Editing a phrase leaves its neighbor unchanged");

  await request({ type: "resetPreferences" });
  await restartAfter(0);
  assert.equal(primary.views[0].preferences.labPinnedPhrases, false);
  assert.deepEqual(await saved(), edited);
  await assert.rejects(
    request({ type: "unpinPhrase", id: neighbor.id, revision: neighbor.revision }),
    /Turn on Pinned phrases/,
  );
  await enable(true);
  await request({ type: "unpinPhrase", id: neighbor.id, revision: neighbor.revision });
  assert.deepEqual(await saved(), [edited[0]], "Deleting one phrase keeps the other shortcut");
});

test("a phrase never replaces a draft another viewer started", async (t) => {
  const other = await connect();
  const threadId = primary.views[0].selected;
  const act = (action: Extract<WorkspaceCommand, { type: "thread" }>["action"]) =>
    request({ type: "thread", threadId, action });
  const phrase = { type: "submit", text: progress.text, emptyDraft: true } as const;
  await other.request({
    type: "thread",
    threadId,
    action: { type: "setDraft", draft: "Unsent work" },
  });
  await assert.rejects(act(phrase), /The draft changed/, "Phrases must not discard a draft");
  const view = (await connect(threadId)).views[0];
  assert.equal(view.threads[threadId]?.draft, "Unsent work");
  const sent = async () =>
    (await connect(threadId)).views[0].entries.changed.filter(
      ([, entry]) => entry.type === "user" && entry.text === progress.text,
    ).length;
  assert.equal(await sent(), 0);

  await act({ type: "setDraft", draft: "" });
  await act(phrase);
  await t.waitFor(async () => assert.equal(await sent(), 1), { timeout: 15000, interval: 200 });
});

test("a paired phone receives phrases only while the feature is on and cannot change them", async (t) => {
  await clear(t);
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  await enable(true);
  await pin(progress, desktop);
  const latest = () => phone.views.findLast((view) => view.preferences)?.preferences;
  await t.waitFor(() => assert.deepEqual(latest()?.pinnedPhrases?.[0]?.content, progress));
  const { id, revision } = (await saved())[0]!;
  for (const command of [
    { type: "pinPhrase", content: review },
    { type: "editPhrase", id, revision, content: review },
    { type: "unpinPhrase", id, revision },
    { type: "preferences", changes: { labPinnedPhrases: false } },
  ] satisfies WorkspaceCommand[])
    await assert.rejects(phone.request(command), /unavailable on a paired phone/);
  assert.deepEqual((await saved())[0]?.content, progress);
  await enable(false);
  await t.waitFor(() => assert.equal(latest()?.labPinnedPhrases, false));
  assert.ok(!("pinnedPhrases" in latest()!), "A phone must not receive hidden phrases");
});

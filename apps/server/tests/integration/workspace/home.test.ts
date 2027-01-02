import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { HomePlacement, PreferencePatch } from "@tuki/protocol";
import {
  useServer,
  thread,
  profileDir,
  connect,
  primary,
  request,
  requestRaw,
  restartAfter,
  type RpcClient,
} from "@tuki/testing/workspace-rpc";
import { phoneThreads, startPhoneHost } from "@tuki/testing/phone-host";

useServer();

const layout: HomePlacement[] = [
  { section: "attention", hidden: false },
  { section: "recent", hidden: false },
  { section: "running", hidden: true },
  { section: "prompt", hidden: false },
];
const preferences = async () => (await connect()).views[0].preferences;
const change = (changes: PreferencePatch, client: RpcClient = primary) =>
  client.request({ type: "preferences", changes });
const latest = (client: RpcClient) =>
  client.views.findLast((view) => view.preferences)?.preferences?.homeLayout;

test("viewers share one arrangement, refuse a broken one and keep it after a restart", async (t) => {
  t.after(() => change({ labHome: false }));
  await assert.rejects(
    change({ homeLayout: layout, expectedHomeLayout: [] }),
    /Turn on Home in Settings.*Lab/,
  );
  await change({ labHome: true, fontSize: 17 });
  assert.deepEqual((await preferences()).homeLayout, []);
  const web = await connect(undefined, true);
  t.after(() => web.close());
  await change({ homeLayout: layout, expectedHomeLayout: [] });
  await t.waitFor(() => assert.deepEqual(latest(web), layout, "Another viewer sees the layout"));
  await assert.rejects(
    change({ homeLayout: [...layout, layout[0]!], expectedHomeLayout: layout }),
    /Place each Home section once/,
    "A repeated section must be refused",
  );
  for (const placed of [
    { section: "usage", hidden: false },
    { section: "recent" },
    { section: "recent", hidden: false, width: 2 },
  ])
    await assert.rejects(
      requestRaw({
        type: "preferences",
        changes: { homeLayout: [placed], expectedHomeLayout: layout },
      }),
      /Invalid/,
    );
  assert.deepEqual((await preferences()).homeLayout, layout);
  await assert.rejects(change({ homeLayout: [] }), /Update Tuki/);
  await assert.rejects(
    change({ expectedHomeLayout: layout, fontSize: 19 }),
    /Specify a Home layout/,
  );
  await assert.rejects(
    change({ expectedHomeLayout: [], homeLayout: [], fontSize: 20 }, web),
    { code: "homeLayoutChanged" },
    "A stale layout must reject the entire patch",
  );
  const partial = layout.slice(0, 1);
  await change({ homeLayout: partial, expectedHomeLayout: layout });
  await change({ homeLayout: layout, expectedHomeLayout: partial }, web);
  assert.equal("expectedHomeLayout" in (await preferences()), false);
  await restartAfter(0);
  assert.deepEqual(primary.views[0].preferences.homeLayout, layout);
  assert.equal(primary.views[0].preferences.fontSize, 17);
  await request({ type: "resetPreferences" });
  assert.deepEqual((await preferences()).homeLayout, []);
  assert.equal((await preferences()).labHome, false);
});

test("a phone arranges Home without gaining another setting and loses that on revocation", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(async () => {
    await stop();
    await change({ labHome: false });
  });
  const denied = /unavailable on a paired phone/;
  assert.equal(phone.views[0].preferences.homeLayout, undefined);
  await assert.rejects(
    change({ homeLayout: layout, expectedHomeLayout: [] }, phone),
    /Turn on Home in Settings.*Lab/,
  );
  await assert.rejects(change({ labHome: true }, phone), denied);
  await change({ labHome: true }, desktop);
  await change({ homeLayout: layout, expectedHomeLayout: [] }, phone);
  await t.waitFor(() => assert.deepEqual(latest(desktop), layout));
  await t.waitFor(() => assert.deepEqual(latest(phone), layout));
  await assert.rejects(change({ homeLayout: [], expectedHomeLayout: [] }, phone), {
    code: "homeLayoutChanged",
  });
  const before = await preferences();
  const others: PreferencePatch[] = [
    {},
    { labContexts: true },
    { fontSize: 20 },
    { theme: "tuki" },
    { sendKey: "mod-enter" },
    { provider: "codex" },
    { promptSuggestions: { mode: "agent" } },
    { autoResume: false },
    { openLinksExternally: true },
    { defaultBrowserAccess: false },
    { defaultWorkspaceTools: false },
    { agentMessages: "automatic" },
    { labHome: false },
    { labContexts: true },
    { labWorkflows: true },
    { labScheduledTasks: true },
    { labThreadProfiler: true },
    { labPinnedPhrases: true },
  ];
  for (const other of others) {
    await assert.rejects(change(other, phone), denied);
    if (Object.keys(other).length)
      await assert.rejects(
        change({ homeLayout: [], expectedHomeLayout: layout, ...other }, phone),
        denied,
        "A layout must not carry another setting",
      );
  }
  assert.deepEqual(await preferences(), before);
  const { devices } = await desktop.request({ type: "phones", action: "list" });
  await desktop.request({
    type: "phones",
    action: "revoke",
    id: devices[0]!.id,
  });
  await assert.rejects(change({ homeLayout: [], expectedHomeLayout: layout }, phone));
  assert.deepEqual((await preferences()).homeLayout, layout);
});

test("a prompt from Home opens as a draft for that viewer alone, in its project or in none", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const { root } = await desktop.request({ type: "projects" });
  const original = desktop.views[0].selected;
  await change({ labHome: true }, desktop);
  for (const [draft, project] of [
    ["Check tides", root],
    ["Plan a walk", null],
  ] as const) {
    const open = {
      type: "openHomeDraft",
      root: project,
      requestId: crypto.randomUUID(),
      draft,
    } as const;
    const created = await phone.request(open);
    const found = Object.values(phoneThreads(phone)).find((thread) => thread.draft === draft);
    assert.ok(found, "Publish the selected draft before acknowledging creation");
    const id = found.id;
    assert.equal(created, id, "The reply identifies this draft");
    assert.equal(phone.views.at(-1)?.selected, id);
    assert.equal(await phone.request(open), id);
    await assert.rejects(desktop.request(open), /different prompt or viewer/);
    await t.waitFor(() =>
      assert.equal(phoneThreads(desktop)[id]?.draft, draft, "The other viewer sees the new draft"),
    );
    const reopened = await connect(id);
    t.after(() => reopened.close());
    const [view] = reopened.views;
    assert.equal(view.threads[id]?.workspace === root, project !== null);
    assert.equal(view.threads[id]?.noHistory, true);
    assert.equal(view.threads[id]?.busy ?? false, false);
    assert.deepEqual(view.entries.changed, [], "Opening a prompt must not send it");
    assert.deepEqual(view.outbox.queue, []);
  }
  assert.ok(desktop.views.every((view) => (view.selected ?? original) === original));
});

test("Home retries identify one durable draft without replacing edits or restoring deleted work", async (t) => {
  await change({ labHome: true });
  const other = await connect(undefined, true);
  t.after(() => other.close());
  const project = profileDir();
  const draft = "Compare the river crossings";
  for (const root of [project, null]) {
    const command = {
      type: "openHomeDraft",
      root,
      requestId: crypto.randomUUID(),
      draft,
    } as const;
    await change({ defaultBrowserAccess: false });
    await assert.rejects(requestRaw({ ...command, root: undefined }), /Invalid/);
    await assert.rejects(requestRaw({ ...command, requestId: "invalid" }), /Invalid/);
    await assert.rejects(requestRaw({ ...command, draft: " " }), /Invalid/);
    const [id, retry] = await Promise.all([primary.request(command), other.request(command)]);
    assert.equal(retry, id);
    assert.equal(other.views.at(-1)?.selected, id);
    await assert.rejects(primary.request({ ...command, draft: draft + "!" }), /different prompt/);
    await assert.rejects(
      primary.request({ ...command, root: root ? null : project }),
      /different prompt/,
    );
    const next = await primary.request({
      ...command,
      requestId: crypto.randomUUID(),
    });
    assert.notEqual(id, next, "An intentional repeat gets its own conversation");
    const viewer = await connect(next, true);
    t.after(() => viewer.close());
    const original = viewer.views[0].threads[id]!;
    assert.equal(original.draft, draft);
    assert.equal(original.workspace === project, !!root);
    assert.equal(original.workspace === viewer.views[0].threads[next]!.workspace, !!root);
    const { act } = thread(other, id);
    await act({ type: "setDraft", draft: "Newer edits" });
    await change({ defaultBrowserAccess: true });
    assert.equal(await viewer.request(command), id);
    const recovered = (await connect(id)).views[0];
    assert.equal(recovered.threads[id]?.draft, "Newer edits");
    assert.equal(recovered.chat.browserAccess, false, "Never reapply new thread access on retry");
    await act({ type: "setArchived", archived: true });
    await assert.rejects(viewer.request(command), /Restore/);
    await act({ type: "deleteThread" });
    await assert.rejects(viewer.request(command), /deleted/);
    assert.equal((await connect(next)).views[0].threads[next]?.draft, draft);
  }
});

test("Home saves the request and draft together and recovers after restart", async () => {
  await change({ labHome: true });
  const root = profileDir();
  const command = {
    type: "openHomeDraft",
    root,
    requestId: crypto.randomUUID(),
    draft: "Map the falls",
  } as const;
  {
    using db = new DatabaseSync(join(root, "tuki.sqlite3"));
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TRIGGER refuse_receipt BEFORE INSERT ON home_drafts
      BEGIN SELECT RAISE(ABORT, 'refuse receipt'); END`);
    await assert.rejects(request(command));
    db.exec("DROP TRIGGER refuse_receipt");
    assert.equal(
      db
        .prepare("SELECT count(*) n FROM threads WHERE json_extract(data,'$.draft')=?")
        .get(command.draft)?.n,
      0,
    );
  }
  const id = await primary.request(command);
  await thread(primary, id).act({ type: "setDraft", draft: "" });
  await restartAfter(0);
  assert.equal(await primary.request(command), id);
  const [view] = (await connect(id)).views;
  assert.equal(view.threads[id]?.draft, "");
  assert.deepEqual(view.entries.changed, []);
  await change({ labHome: false, defaultBrowserAccess: false });
  await assert.rejects(primary.request(command), /Turn on Home/);
});

test("workflow approvals stay on the host even with Home enabled on a phone", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const { root } = await desktop.request({ type: "projects" });
  await change({ labHome: true, labWorkflows: true }, desktop);
  const flow = await desktop.request({
    type: "createWorkflow",
    root,
    definition: {
      name: "Survey",
      trigger: { type: "manual" },
      steps: [
        {
          id: "share",
          run: { type: "approval", question: "Publish the survey?" },
        },
      ],
    },
  });
  await desktop.request({
    type: "runWorkflow",
    target: { id: flow.id, root, revision: flow.revision },
  });
  const waiting = await t.waitFor(
    () => {
      const current = desktop.views
        .findLast((v) => v.workflows)
        ?.workflows?.find((w) => w.id === flow.id);
      assert.equal(current?.runs[0]?.status, "waiting");
      return current!;
    },
    { timeout: 15000 },
  );
  const answer = {
    type: "answerWorkflow",
    target: { id: waiting.id, root, revision: waiting.revision },
    runId: waiting.runs[0]!.id,
    stepId: "share",
    approve: false,
  } as const;
  await assert.rejects(phone.request(answer), /unavailable on a paired phone/);
  assert.ok(phone.views.every((v) => v.workflows === undefined));
  const handled = await desktop.request(answer);
  assert.equal(handled.runs[0]?.status, "rejected");
  await change({ labHome: false, labWorkflows: false }, desktop);
});

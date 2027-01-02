import { test } from "node:test";
import assert from "node:assert/strict";
import { createThread, startPhoneHost } from "@tuki/testing/phone-host";
import {
  useServer,
  connect,
  primary,
  restartAfter,
  thread,
  createRpcProfile,
} from "@tuki/testing/workspace-rpc";

useServer();

test("sidebar order survives activity, a stale second window, unpin and restart", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const a = await createThread(t, desktop, "Review");
  const b = await createThread(t, desktop, "Build");
  const c = await createThread(t, desktop, "Ship");
  const pin = (id: string, pinned = true) => thread(desktop, id).act({ type: "pin", pinned });
  await pin(a);
  await pin(b);
  const other = await connect(a);
  const revision = other.views[0].sidebar.revision;
  const order = (ids: string[]) =>
    ({
      type: "changeSidebar",
      revision,
      change: { type: "orderPins", ids },
    }) as const;
  assert.equal(other.views[0].canArrange, true);
  assert.equal(phone.views[0].canArrange, false);
  await assert.rejects(phone.request(order([a, b])), /unavailable/);
  await assert.rejects(desktop.request(order([a, a])), /changed/);
  await assert.rejects(desktop.request(order([a, c])), /changed/);
  await desktop.request(order([a, b]));
  await t.waitFor(() =>
    assert.ok(
      other.views.some((v) => v.threads?.[a]?.pinRank === 0 && v.threads?.[b]?.pinRank === 1),
    ),
  );
  await assert.rejects(other.request(order([b, a])), /changed/);
  await pin(c);
  await thread(other, a).act({ type: "setDraft", draft: "Later activity" });
  const snapshot = async () => (await connect()).views[0];
  const ranks = async () => {
    const { threads } = await snapshot();
    return [a, b, c].map((id) => threads[id]?.pinRank);
  };
  assert.deepEqual(await ranks(), [0, 1, 2]);
  const beforeRepin = (await snapshot()).sidebar.revision;
  await pin(b, false);
  await pin(b);
  await assert.rejects(desktop.request({ ...order([a, b, c]), revision: beforeRepin }), /changed/);
  assert.deepEqual(await ranks(), [0, 3, 2]);
  await restartAfter(Date.now());
  assert.deepEqual(await ranks(), [0, 3, 2]);
});

test("pinning publishes a private empty composer", async () => {
  const { root } = await primary.request({ type: "projects" });
  const id = await primary.request({
    type: "newThread",
    root,
    provider: "claude",
    parentId: null,
    draft: "",
  });
  await thread(primary, id).act({ type: "pin", pinned: true });
  assert.equal((await connect()).views[0].threads[id]?.pinned, true);
});

test("project groups are exclusive and dissolve without changing the project order", async (t) => {
  const { phone, stop } = await startPhoneHost();
  t.after(stop);
  const layout = async () => (await connect()).views[0].sidebar;
  const save = async (change: import("@tuki/protocol").SidebarChange) =>
    primary.request({ type: "changeSidebar", revision: (await layout()).revision, change });
  const before = await layout();
  const projectId = before.projects[0]!;
  await save({ type: "createGroup", name: "Garden" });
  await assert.rejects(save({ type: "createGroup", name: " garden " }), /unique/);
  await save({ type: "createGroup", name: "Forest" });
  const [a, b] = (await layout()).groups;
  assert.ok(a && b);
  await assert.rejects(
    phone.request({
      type: "changeSidebar",
      revision: (await layout()).revision,
      change: { type: "dissolveGroup", id: b.id },
    }),
    /unavailable/,
  );
  await save({ type: "groupProject", groupId: a.id, projectId });
  await save({ type: "groupProject", groupId: b.id, projectId });
  await save({ type: "orderGroups", ids: [b.id, a.id] });
  await save({ type: "renameGroup", id: b.id, name: "Orchard" });
  await restartAfter(Date.now());
  const after = await layout();
  assert.deepEqual(
    after.groups.map((g) => [g.name, g.projects]),
    [
      ["Orchard", [projectId]],
      ["Garden", []],
    ],
  );
  await save({ type: "dissolveGroup", id: b.id });
  assert.deepEqual((await layout()).projects, before.projects);
  await assert.rejects(save({ type: "groupProject", groupId: b.id, projectId }), /changed/);
});

test("saved views survive restart and unavailable definitions leave the phone", async (t) => {
  const { phone, stop } = await startPhoneHost();
  t.after(stop);
  const layout = async () => (await connect()).views[0].sidebar;
  await primary.request({
    type: "changeLabels",
    change: { type: "create", name: "Check", color: "#123456", description: "", threadIds: [] },
  });
  const label = (await connect()).views[0].preferences.threadLabels.find(
    (l) => l.name === "Check",
  )!;
  const filter: import("@tuki/protocol").SidebarFilter = {
    name: "Review",
    projects: [],
    groups: [],
    labels: [label.id],
    matchAny: true,
    pinnedOnly: false,
    status: "all",
  };
  const save = {
    type: "changeSidebar",
    revision: (await layout()).revision,
    change: {
      type: "saveView",
      id: null,
      filter,
    },
  } as const;
  await assert.rejects(phone.request(save), /unavailable/);
  await assert.rejects(primary.requestRaw({ ...save, change: { type: "saveView", filter } }));
  await primary.request(save);
  await assert.rejects(primary.request(save), /changed/);
  const [view] = (await layout()).views;
  assert.ok(view);
  assert.deepEqual(view.filter, filter);
  const latest = () => phone.views.findLast((v) => v.sidebar)?.sidebar;
  await t.waitFor(() => assert.deepEqual(latest()?.views, [view]));
  await primary.request({
    type: "changeLabels",
    change: { type: "delete", id: label.id, revision: label.revision },
  });
  await t.waitFor(() => assert.deepEqual(latest()?.views, []));
  assert.ok(!phone.views.some((v) => v.preferences && "sidebar" in v.preferences));
  await restartAfter(Date.now());
  const stale = await layout();
  assert.deepEqual(stale.views, [view]);
  await assert.rejects(
    primary.request({ ...save, revision: stale.revision, change: { ...save.change, id: view.id } }),
    /filter/,
  );
  await primary.request({
    type: "changeSidebar",
    revision: stale.revision,
    change: {
      type: "saveView",
      id: view.id,
      filter: { ...view.filter, labels: [], pinnedOnly: true },
    },
  });
  const repaired = await layout();
  assert.equal(repaired.views[0]?.filter.pinnedOnly, true);
  await primary.request({
    type: "changeSidebar",
    revision: repaired.revision,
    change: { type: "deleteView", id: view.id },
  });
  assert.deepEqual((await layout()).views, []);
});

test("project order changes no registrations and rejects a stale membership", async () => {
  using folder = createRpcProfile();
  const root = folder.path;
  await primary.request({ type: "addRoot", root });
  const before = (await connect()).views[0];
  const ids = before.sidebar.projects.toReversed();
  assert.ok(ids.length >= 2);
  const save = (projects: string[]) =>
    primary.request({
      type: "changeSidebar",
      revision: before.sidebar.revision,
      change: { type: "orderProjects", ids: projects },
    });
  await assert.rejects(save(ids.slice(1)), /changed/);
  await save(ids);
  await restartAfter(Date.now());
  const after = (await connect()).views[0];
  assert.deepEqual(after.sidebar.projects, ids);
  assert.deepEqual(after.projectFolders, before.projectFolders);
});

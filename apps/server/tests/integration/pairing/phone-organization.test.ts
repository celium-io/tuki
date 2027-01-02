import assert from "node:assert/strict";
import { test } from "node:test";
import { WebSocket } from "ws";
import { useServer, connect, connectViewer, thread } from "@tuki/testing/workspace-rpc";
import { startPhoneHost } from "@tuki/testing/phone-host";

useServer();

test("a phone sees organization across reconnect without receiving edit authority", async (t) => {
  const { desktop, phone, url, device, stop } = await startPhoneHost();
  t.after(stop);
  const id = desktop.views[0].selected;
  const owner = thread(desktop, id).act;
  await owner({ type: "setDraft", draft: "Plan the route" });
  await owner({ type: "pin", pinned: true });
  const snapshot = async () => {
    const viewer = await connect(id);
    const revision = viewer.views[0].threads[id]!.organizationRevision!;
    await viewer.close();
    return revision;
  };
  const state = { type: "snoozed", until: Date.now() + 3600000 } as const;
  await owner({ type: "setOrganization", revision: await snapshot(), state });
  const reopened = await connectViewer(new WebSocket(url, { origin: "capacitor://localhost" }), {
    version: 1,
    device,
  });
  t.after(() => reopened.close());
  const saved = reopened.views[0].threads[id]!;
  assert.equal(saved.pinned, true);
  assert.deepEqual(saved.organization, state);
  assert.equal(saved.organizationRevision, undefined);
  const latest = () => phone.views.findLast((v) => v.threads?.[id])?.threads?.[id];
  await t.waitFor(() => assert.deepEqual(latest()?.organization, state));
  assert.equal(latest()?.pinned, true);
  assert.equal(latest()?.organizationRevision, undefined);
  await assert.rejects(
    phone.request({ type: "threadImpact", threadId: id, settle: true }),
    /unavailable on a paired phone/,
  );
  const projectId = desktop.views[0].projectFolders.find((f) => f.primary && f.id)!.id!;
  const project = {
    type: "setProjectSnooze",
    projectId,
    revision: reopened.views[0].resourceRevision ?? desktop.views[0].resourceRevision,
    change: { type: "snooze", until: null },
  } as const;
  await assert.rejects(phone.request(project), /unavailable on a paired phone/);
  const host = await connect(id);
  await host.request({ ...project, revision: host.views[0].resourceRevision });
  await t.waitFor(() =>
    assert.deepEqual(phone.views.findLast((v) => v.projectSnoozes)?.projectSnoozes?.[projectId], {
      type: "snoozed",
      until: null,
    }),
  );
  const fresh = await connect(id);
  await fresh.request({
    ...project,
    revision: fresh.views[0].resourceRevision,
    change: { type: "wake" },
  });
  await t.waitFor(() =>
    assert.deepEqual(phone.views.findLast((v) => v.projectSnoozes)?.projectSnoozes, {}),
  );
  await host.close();
  await fresh.close();
  const mobile = thread(phone, id).act;
  const revision = await snapshot();
  await assert.rejects(mobile({ type: "pin", pinned: false }), /unavailable on a paired phone/);
  await assert.rejects(
    mobile({ type: "setOrganization", revision, state: { type: "active" } }),
    /unavailable on a paired phone/,
  );
  assert.equal(await snapshot(), revision);
  await owner({
    type: "setOrganization",
    revision,
    state: { type: "settled" },
  });
  await t.waitFor(() => assert.equal(latest()?.organization?.type, "settled"));
  await owner({ type: "submit", text: "Plan the route" });
  await t.waitFor(() => assert.ok(desktop.views.some((v) => v.threads?.[id]?.completedTurn)), {
    timeout: 15000,
  });
  await t.waitFor(() => assert.equal(latest()?.organization, undefined));
  assert.equal(latest()?.pinned, true);
});

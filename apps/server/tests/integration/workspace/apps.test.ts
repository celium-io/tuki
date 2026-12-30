import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppCommand, AppRecords } from "@tuki/protocol";
import {
  useServer,
  connect,
  primary,
  request,
  requestRaw,
  restartAfter,
} from "@tuki/testing/workspace-rpc";
import { startPhoneHost } from "@tuki/testing/phone-host";

useServer();

const list = { type: "list", after: null } as const;
const app = <A extends AppCommand>(action: A, viewer = primary) =>
  viewer.request({ type: "apps", action });
const enable = (labApps: boolean) => request({ type: "preferences", changes: { labApps } });
test("personal apps separate draft publication from row revisions and survive restart", async (t) => {
  await assert.rejects(app(list), /Turn on Apps/);
  await enable(true);
  const other = await connect(undefined, true);
  t.after(() => other.close());
  const start = other.views[0].appsRevision;
  const create = {
    type: "createDraft",
    name: "Field notes",
    layout: "list",
    fields: [
      { id: "title", label: "Title", required: true, kind: { type: "text" } },
      {
        id: "star",
        label: "Favorite",
        required: false,
        kind: { type: "boolean" },
      },
    ],
  } satisfies AppCommand;
  await assert.rejects(
    requestRaw({ type: "apps", action: { ...create, script: "forbidden" } }),
    /Invalid/,
  );
  await assert.rejects(app({ ...create, layout: "gallery" }), /image/);
  assert.deepEqual(await app(list), []);
  const receipt = await app(create);
  await t.waitFor(() =>
    assert.ok(other.views.some((v) => v.appsRevision && v.appsRevision !== start)),
  );
  const [draft] = await app(list, other);
  assert.ok(draft);
  const id = draft.id;
  assert.deepEqual(receipt, { id, revision: 1, published: null });
  assert.deepEqual(draft, {
    id,
    name: create.name,
    revision: 1,
    hasDraft: true,
    draftName: create.name,
    fieldLabels: ["Title", "Favorite"],
    published: null,
  });
  const open = { type: "open", app: id, draft: true, revision: 1 } as const;
  await assert.rejects(app({ ...open, draft: false }), /unavailable/);
  const target = { app: id, published: 1, view: "List" };
  const rows = <C extends AppRecords>(change: C, viewer = primary) =>
    app({ type: "records", target, change }, viewer);
  const read = async (trash = false) => await rows({ type: "list", trash, after: null });
  await assert.rejects(read());
  const publish = { type: "publish", app: id, revision: 1 } as const;
  await app(publish);
  await assert.rejects(app(publish, other), /changed/);
  await assert.rejects(app(open), /changed/);
  const add = { type: "create", fields: { title: "Observations" } } as const;
  await assert.rejects(rows({ ...add, fields: { hidden: "Forbidden" } }), /hidden/);
  await assert.rejects(app({ type: "records", target: { ...target, published: 2 }, change: add }));
  assert.equal(await rows(add), null);
  assert.deepEqual(await app(list, other), [
    { ...draft, revision: 2, published: 1, hasDraft: false, draftName: null },
  ]);
  const page = await read();
  assert.equal(page.items.length, 1);
  const row = { id: page.items[0]!.id, revision: 1 };
  await rows({ type: "setFlag", row, field: "star", value: true });
  await assert.rejects(rows({ type: "delete", row }, other), /changed/);
  await assert.rejects(
    rows({ type: "edit", row, set: { title: "Old" }, clear: [] }, other),
    /changed/,
  );
  await rows({ type: "delete", row: { ...row, revision: 2 } });
  assert.deepEqual((await read()).items, []);
  await assert.rejects(
    requestRaw({
      type: "apps",
      action: {
        type: "records",
        target,
        change: { type: "purge", row: { ...row, revision: 3 } },
      },
    }),
    /Invalid/,
  );
  await rows({ type: "restore", row: { ...row, revision: 3 } });
  await enable(false);
  await assert.rejects(read(), /Turn on Apps/);
  await restartAfter(0);
  await enable(true);
  assert.deepEqual((await read()).items, [
    { ...row, revision: 4, fields: { title: "Observations", star: true } },
  ]);
  assert.ok(!JSON.stringify(primary.views).includes("Observations"));
});

test("a paired viewer cannot list or enable personal apps", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  await desktop.request({ type: "preferences", changes: { labApps: true } });
  await assert.rejects(app(list, phone), /unavailable/);
  await assert.rejects(
    app({ type: "builder", action: { type: "open", target: null } }, phone),
    /unavailable/,
  );
  await assert.rejects(
    app(
      {
        type: "chat",
        target: { app: "unknown", published: 1, view: "List" },
        action: { type: "read", before: null },
      },
      phone,
    ),
    /unavailable/,
  );
  await assert.rejects(
    phone.request({ type: "preferences", changes: { labApps: true } }),
    /unavailable/,
  );
  assert.ok(
    phone.views.every((v) => v.appsRevision === undefined && v.preferences?.labApps === undefined),
  );
});

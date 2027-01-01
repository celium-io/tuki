import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { AppCommand, AppRecords } from "@tuki/protocol";
import {
  useServer,
  connect,
  primary,
  profileDir,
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

test("a source preview belongs to one viewer and refresh preserves local edits and the bin", async (t) => {
  await enable(true);
  const other = await connect(undefined, true);
  t.after(() => other.close());
  const { id } = await app({
    type: "createDraft",
    name: "Orchard",
    layout: "list",
    fields: [
      { id: "title", label: "Name", required: true, kind: { type: "text" } },
      {
        id: "star",
        label: "Favorite",
        required: false,
        kind: { type: "boolean" },
      },
    ],
  });
  await app({ type: "publish", app: id, revision: 1 });
  const target = { app: id, published: 1, view: "List" };
  const read = () =>
    app({
      type: "records",
      target,
      change: { type: "list", trash: false, after: null },
    });
  const source = {
    url: null,
    key: "sku",
    columns: { title: "name" },
    refresh: "manual",
  } as const;
  const preview = (name: string, revision = "") =>
    app({
      type: "source",
      target,
      action: {
        type: "preview",
        revision,
        source,
        document: JSON.stringify([
          { sku: 1, name },
          { sku: 2, name: "Pear" },
        ]),
      },
    });
  const apply = (ticket: string, viewer = primary) =>
    app({ type: "source", target, action: { type: "apply", ticket } }, viewer);
  await assert.rejects(
    app({
      type: "source",
      target,
      action: {
        type: "preview",
        revision: "",
        source: { ...source, url: "https://127.0.0.1/private" },
        document: null,
      },
    }),
    /public HTTPS/,
  );
  const first = await preview("Apple");
  assert.equal(first.preview?.changes.length, 2);
  assert.deepEqual((await read()).items, []);
  await assert.rejects(apply(first.ticket!, other), /expired/);
  const saved = await apply(first.ticket!);
  await assert.rejects(apply(first.ticket!), /expired/);
  await assert.rejects(preview("Stale"), /changed/);
  const revision = saved.state.revision;
  const { items } = await read();
  const apple = items.find((item) => item.fields.title === "Apple")!;
  const pear = items.find((item) => item.fields.title === "Pear")!;
  const pending = await preview("Crabapple", revision);
  await app(
    {
      type: "records",
      target,
      change: {
        type: "setFlag",
        row: { id: apple.id, revision: 1 },
        field: "star",
        value: true,
      },
    },
    other,
  );
  await assert.rejects(apply(pending.ticket!), /changed/);
  const fresh = await preview("Crabapple", revision);
  assert.equal(fresh.preview?.unchanged, 1);
  assert.deepEqual(fresh.preview?.changes, [
    {
      key: "1",
      before: { id: apple.id, revision: 2, fields: { title: "Apple" } },
      fields: { title: "Crabapple" },
    },
  ]);
  await assert.rejects(
    requestRaw({
      type: "apps",
      action: {
        type: "source",
        target,
        action: { type: "apply", ticket: fresh.ticket, document: "[]" },
      },
    }),
    /Invalid/,
  );
  const updated = await apply(fresh.ticket!);
  assert.deepEqual((await read()).items.find((item) => item.id === apple.id)?.fields, {
    title: "Crabapple",
    star: true,
  });
  await app({
    type: "records",
    target,
    change: {
      type: "edit",
      row: { id: apple.id, revision: 3 },
      set: { title: "Local" },
      clear: [],
    },
  });
  await app({
    type: "records",
    target,
    change: { type: "delete", row: { id: pear.id, revision: 1 } },
  });
  const skipped = await preview("Another", updated.state.revision);
  assert.deepEqual(skipped.preview, { changes: [], unchanged: 0, skipped: 2 });
  await enable(false);
  await enable(true);
  await assert.rejects(apply(skipped.ticket!), /expired/);
  await restartAfter(0);
  assert.equal((await preview("Another", updated.state.revision)).preview?.skipped, 2);
  await app({
    type: "source",
    target,
    action: { type: "disconnect", revision: updated.state.revision },
  });
  assert.deepEqual(
    (await read()).items.map((r) => r.fields.title),
    ["Local"],
  );
  assert.ok(!JSON.stringify(primary.views).includes("Crabapple"));
});

test("the host pauses an overdue invalid feed on startup without contacting the address", async (t) => {
  await enable(true);
  const { id } = await app({
    type: "createDraft",
    name: "Trees",
    layout: "list",
    fields: [{ id: "title", label: "Name", required: true, kind: { type: "text" } }],
  });
  await app({ type: "publish", app: id, revision: 1 });
  const target = { app: id, published: 1, view: "List" };
  const source = {
    url: "https://127.0.0.1/trees.json",
    key: "id",
    columns: { title: "name" },
    refresh: "daily",
  };
  const state = { source, revision: "scheduled", next: 1, checked: 0, status: "" };
  await enable(false);
  {
    using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"), { timeout: 5000 });
    db.prepare("INSERT INTO app_sources(app,view,collection,state,due) VALUES(?,?,?,?,?)").run(
      id,
      target.view,
      "items",
      JSON.stringify(state),
      1,
    );
  }
  await restartAfter(0);
  const read = () => app({ type: "source", target, action: { type: "read" } });
  await assert.rejects(read(), /Turn on Apps/);
  {
    using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"), { timeout: 5000 });
    assert.equal(db.prepare("SELECT due FROM app_sources WHERE app=?").get(id)?.due, 1);
  }
  await enable(true);
  await restartAfter(0);
  await t.waitFor(async () => {
    const { state } = await read();
    assert.equal(state.next, null);
    assert.equal(state.source?.refresh, "manual");
    assert.match(state.status, /Refresh failed/);
    assert.equal(state.checked, 0);
  });
  assert.ok(!JSON.stringify(primary.views).includes("trees.json"));
});

test("a paired viewer cannot list or enable personal apps", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  await desktop.request({ type: "preferences", changes: { labApps: true } });
  await assert.rejects(app(list, phone), /unavailable/);
  await assert.rejects(
    app(
      {
        type: "source",
        target: { app: "unknown", published: 1, view: "List" },
        action: { type: "read" },
      },
      phone,
    ),
    /unavailable/,
  );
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

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { AppBuilderAction } from "@tuki/protocol";
import { appPeer } from "@tuki/testing/paths";
import {
  connect,
  primary,
  profileDir,
  request,
  requestRaw,
  restartAfter,
  useServer,
} from "@tuki/testing/workspace-rpc";

useServer();

test("the builder stages only an editable design and recovery never rewinds records", async (t) => {
  const build = <A extends AppBuilderAction>(action: A, viewer = primary) =>
    viewer.request({ type: "apps", action: { type: "builder", action } });
  const open = (target: { app: string; revision: number } | null) =>
    build({ type: "open", target });
  const choice = { agent: "Test assistant", model: "Detailed" };
  const ask = (
    text: string,
    target: { app: string; revision: number } | null = null,
    id: string = crypto.randomUUID(),
  ) =>
    build({
      type: "suggest",
      ...choice,
      id,
      target,
      text,
      history: [],
    });
  const list = () => request({ type: "apps", action: { type: "list", after: null } });
  await assert.rejects(open(null), /Apps/);
  await request({ type: "preferences", changes: { labApps: true } });
  assert.deepEqual((await open(null)).agents, {});
  await assert.rejects(ask("Create"), /verified/);
  process.env.TUKI_TEST_APP_COMMAND = JSON.stringify([process.execPath, appPeer]);
  t.after(() => {
    delete process.env.TUKI_TEST_APP_COMMAND;
  });
  await restartAfter(0);
  assert.deepEqual((await open(null)).agents, {
    "Test assistant": ["Standard", "Detailed"],
    "Test reviewer": ["Standard"],
  });
  for (const agent of ["Test reviewer", "unknown"]) {
    await assert.rejects(
      build({
        type: "suggest",
        id: crypto.randomUUID(),
        target: null,
        text: "Make a list",
        history: [],
        agent,
        model: "Detailed",
      }),
      /verified/,
    );
  }
  const other = await connect(undefined, true);
  t.after(() => other.close());
  const id = crypto.randomUUID();
  const pending = assert.rejects(ask("Wait", null, id), /stopped/);
  await assert.rejects(build({ type: "stop", id: "stale" }), /ended/);
  await build({ type: "stop", id });
  await pending;
  const stopped = assert.rejects(ask("Wait"), /stopped/);
  await assert.rejects(ask("Another request"), /Finish/);
  await other.request({ type: "preferences", changes: { labApps: false } });
  await stopped;
  await request({ type: "preferences", changes: { labApps: true } });
  await assert.rejects(ask("Fail"), /failed/);
  const suggestion = await ask("Make a list");
  assert.match(suggestion.answer, /Test assistant \/ Detailed/);
  assert.ok(!JSON.stringify(other.views).includes("Trail supplies"));
  const definition = suggestion.definition!;
  assert.equal(definition.name, "Trail supplies");
  const followUp = {
    type: "suggest",
    ...choice,
    id: crypto.randomUUID(),
    target: null,
    definition: { ...definition, name: "Travel kit" },
    history: [],
    text: "Use a gallery",
  } satisfies AppBuilderAction;
  const gallery = await build(followUp);
  assert.equal(gallery.definition?.name, "Travel kit");
  assert.equal(gallery.definition?.views[0]?.layout, "gallery");
  const question = await build({ ...followUp, id: crypto.randomUUID(), text: "Make it better" });
  assert.match(question.answer, /list or a gallery/);
  assert.equal(question.definition, null);
  const previewId = crypto.randomUUID();
  const held = assert.rejects(
    build({ ...followUp, id: previewId, text: "Preview and wait" }),
    /stopped/,
  );
  await t.waitFor(
    () =>
      assert.ok(
        primary.views.some(
          (v) =>
            v.builderPreview?.id === previewId &&
            v.builderPreview.definition.name === "Work in progress",
        ),
      ),
    { timeout: 5000 },
  );
  assert.ok(!JSON.stringify(other.views).includes("Work in progress"));
  await build({ type: "stop", id: previewId });
  await held;
  assert.deepEqual(await list(), []);
  await assert.rejects(
    requestRaw({
      type: "apps",
      action: {
        type: "builder",
        action: {
          ...followUp,
          definition: { ...definition, script: "invalid" },
        },
      },
    }),
    /Invalid/,
  );
  assert.deepEqual(await list(), []);
  await assert.rejects(
    requestRaw({
      type: "apps",
      action: {
        type: "builder",
        action: {
          type: "save",
          target: null,
          definition: { ...definition, script: "invalid" },
        },
      },
    }),
    /Invalid/,
  );
  const { id: app } = await build({
    type: "save",
    target: null,
    definition,
  });
  const at = (revision: number) => ({ app, revision });
  const publish = (revision: number) =>
    request({ type: "apps", action: { type: "publish", ...at(revision) } });
  await publish(1);
  const incompatible = structuredClone(definition);
  incompatible.collections[0]!.fields[1]!.kind = { type: "text" };
  await assert.rejects(
    build({ ...followUp, target: at(2), definition: incompatible, text: "Rename" }),
    /stored field removed or changed/,
  );
  const extended = structuredClone(definition);
  extended.collections[0]!.fields.push({
    id: "notes",
    label: "Notes",
    kind: { type: "text" },
    required: false,
  });
  extended.views[0]!.fields.push("notes");
  const scopedEdit = await build({
    ...followUp,
    id: crypto.randomUUID(),
    target: at(2),
    definition: extended,
    focus: { view: "List", field: "notes", screen: "phone" },
    text: "Hide the artwork here",
  });
  assert.deepEqual(scopedEdit.definition?.collections, extended.collections);
  assert.deepEqual(scopedEdit.definition?.views[0]?.phone?.hidden, ["art"]);
  assert.deepEqual((await open(at(2))).current, definition);
  const point = (field: string, revision = 2) =>
    build({
      type: "suggest",
      ...choice,
      id: crypto.randomUUID(),
      target: at(revision),
      history: [],
      text: "Enlarge this artwork",
      focus: { view: "List", field },
    });
  await assert.rejects(point("art", 1), /changed/);
  await assert.rejects(point("missing"), /visible/);
  const enlarged = (await point("art")).definition!;
  assert.equal(enlarged.views[0]?.appearance?.imageSize, "large");
  const phone = (text: string, field?: string, revision = 2) =>
    build({
      type: "suggest",
      ...choice,
      id: crypto.randomUUID(),
      target: at(revision),
      history: [],
      text,
      focus: { view: "List", screen: "phone", field },
    });
  const scoped = (await phone("Hide the artwork here")).definition!;
  assert.deepEqual(scoped.views[0], {
    ...definition.views[0],
    phone: { layout: "list", hidden: ["art"] },
  });
  await assert.rejects(phone("Enlarge this artwork", "art"), /selected layout/);
  await assert.rejects(phone("Rename everything"), /selected layout/);
  assert.ok(!primary.views.some((v) => v.builderPreview?.definition.name === "Rename everything"));
  await assert.rejects(phone("Hide the artwork here", "missing"), /visible/);
  assert.equal((await open(at(2))).draft, null);
  for (const change of [
    { corner: "title" },
    { spacing: "arbitrary" },
    { css: "color: red" },
    { sections: [{ start: 2, title: "Invalid" }] },
    {
      sections: [
        { start: 0, title: "One" },
        { start: 0, title: "Two" },
      ],
    },
    { sections: [{ start: 0, title: " " }] },
  ]) {
    const invalid = structuredClone(enlarged);
    Object.assign(invalid.views[0]!.appearance!, change);
    await assert.rejects(
      requestRaw({
        type: "apps",
        action: { type: "builder", action: { type: "save", target: at(2), definition: invalid } },
      }),
    );
  }
  assert.equal((await open(at(2))).draft, null);
  const proposal = await ask("Use a gallery", at(2));
  assert.equal(proposal.definition?.views[0]?.layout, "gallery");
  assert.equal((await open(at(2))).draft, null);
  proposal.definition!.views[0]!.phone = scoped.views[0]!.phone;
  await build({ type: "save", target: at(2), definition: proposal.definition! }, other);
  await assert.rejects(phone("Enlarge this artwork", "art", 3), /visible/);
  await assert.rejects(phone("Hide the artwork here"), /changed/);
  await assert.rejects(build({ type: "save", target: at(2), definition }), /changed/);
  await assert.rejects(ask("Stale", at(2)), /App changed/);
  await build({
    type: "save",
    target: at(3),
    definition: { ...definition, name: "Second draft" },
  });
  const save = {
    type: "apps",
    action: {
      type: "builder",
      action: { type: "save", target: at(4), definition },
    },
  };
  const encoded = JSON.stringify(definition);
  for (const invalid of [
    encoded.replace('"format":1', '"format":0,"format":1'),
    JSON.stringify([definition.format, definition.name, definition.collections, definition.views]),
  ]) {
    assert.notEqual(invalid, encoded);
    await assert.rejects(
      primary.requestRaw(save, (raw) => raw.replace(encoded, invalid)),
      /Invalid app definition/,
    );
    await assert.rejects(
      primary.requestRaw(
        { type: "apps", action: { type: "builder", action: { ...followUp, definition } } },
        (raw) => raw.replace(encoded, invalid),
      ),
      /Invalid app definition/,
    );
  }
  assert.equal((await open(at(4))).draft?.name, "Second draft");
  const history = await build({
    type: "history",
    target: at(4),
    before: null,
  });
  assert.deepEqual(history.drafts, [{ name: "Trail supplies", revision: 3 }]);
  assert.equal(history.versions[0]?.version, 1);
  await build({ type: "recover", target: at(4), checkpoint: 3 });
  assert.deepEqual((await open(at(5))).draft, proposal.definition);
  await build({ type: "discard", target: at(5) });
  const next = structuredClone(proposal.definition!);
  next.collections[0]!.fields.push({
    id: "notes",
    label: "Notes",
    required: false,
    kind: { type: "text" },
  });
  next.views[0]!.fields.push("notes");
  await build({ type: "save", target: at(6), definition: next });
  await assert.rejects(build({ type: "restore", target: at(7), version: 1 }), /draft/);
  await publish(7);
  const fields = { title: "Flask", notes: "Keep this" };
  await request({
    type: "apps",
    action: {
      type: "records",
      target: { app, published: 2, view: "List" },
      change: { type: "create", fields },
    },
  });
  const preview = await build({
    type: "previewVersion",
    target: at(8),
    version: 1,
  });
  assert.deepEqual(preview.views, definition.views);
  assert.deepEqual(preview.collections, next.collections);
  await assert.rejects(build({ type: "restore", target: at(7), version: 1 }), /changed/);
  const restored = await build({
    type: "restore",
    target: at(8),
    version: 1,
  });
  assert.equal(restored.published, 3);
  await restartAfter(0);
  assert.deepEqual((await open(at(9))).current, preview);
  await assert.rejects(build({ type: "save", target: at(9), definition }), /stored field/);
  await build({ type: "save", target: at(9), definition: next });
  await publish(10);
  await restartAfter(0);
  const saved = (await open(at(11))).current!;
  assert.deepEqual(saved.views[0]?.phone, { layout: "list", hidden: ["art"] });
  assert.equal(saved.views[0]?.layout, "gallery");
  assert.deepEqual(saved.views[0]?.fields, next.views[0]?.fields);
  const rows = await request({
    type: "apps",
    action: {
      type: "records",
      target: { app, published: 4, view: "List" },
      change: { type: "list", trash: false, after: null },
    },
  });
  assert.deepEqual(rows.items[0]!.fields, fields);
});

test("a managed Claude installation qualifies only for verified Apps requests", async (t) => {
  const prior = process.env.TUKI_AGENT_NODE;
  t.after(() => {
    if (prior === undefined) delete process.env.TUKI_AGENT_NODE;
    else process.env.TUKI_AGENT_NODE = prior;
  });
  process.env.TUKI_AGENT_NODE = process.execPath;
  await restartAfter(0, { noAdapters: true });
  await request({ type: "preferences", changes: { labApps: true } });
  const installId = crypto.randomUUID();
  const script = join(
    profileDir(),
    "agents",
    installId,
    "claude-acp-example/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js",
  );
  const agent = {
    name: "Claude Agent",
    command: ["tuki:node", script],
    env: { CLAUDE_CODE_EXECUTABLE: "example-cli" },
    enabled: true,
    installId,
    version: "0.120.1",
  };
  const open = () =>
    request({
      type: "apps",
      action: { type: "builder", action: { type: "open", target: null } },
    });
  const saved = await request({
    type: "saveAgent",
    id: "claude",
    revision: null,
    agent,
  });
  assert.deepEqual(
    (await open()).agents,
    process.platform === "win32" ? { claude: ["sonnet", "opus"] } : {},
  );
  assert.deepEqual(await request({ type: "diffReviewers" }), {});
  if (process.platform === "win32") {
    // Fail initialization after observing only whether the CLI override was cleared.
    mkdirSync(dirname(script), { recursive: true });
    writeFileSync(
      script,
      "require('node:fs').writeFileSync(__filename + '.check', String(!process.env.CLAUDE_CODE_EXECUTABLE))",
    );
    await assert.rejects(
      request({
        type: "apps",
        action: {
          type: "builder",
          action: {
            type: "suggest",
            id: crypto.randomUUID(),
            agent: "claude",
            model: "sonnet",
            target: null,
            history: [],
            text: "Make a list",
          },
        },
      }),
      /Builder request failed/,
    );
    assert.equal(readFileSync(script + ".check", "utf8"), "true");
  }
  const revision = saved.find((entry) => entry.id === "claude")?.revision;
  assert.ok(revision);
  await request({
    type: "saveAgent",
    id: "claude",
    revision,
    agent: { ...agent, version: "0.0.1" },
  });
  assert.deepEqual((await open()).agents, {});
});

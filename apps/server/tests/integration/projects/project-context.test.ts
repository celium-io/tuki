import type { ProjectContext, ProjectEdit } from "@tuki/protocol";
import assert from "node:assert/strict";
import { link, mkdir, mkdtempDisposable, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  useServer,
  type RpcClient,
  connect,
  latestChat,
  primary,
  restartAfter,
  setupTarget,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

async function project(t: TestContext, name: string) {
  await primary.request({ type: "preferences", changes: { labContexts: true } });
  const before = primary.views.at(-1)!.selected;
  await primary.request({ type: "createProject", name, git: false });
  await t.waitFor(() => assert.notEqual(primary.views.at(-1)!.selected, before));
  const threadId = primary.views.at(-1)!.selected;
  const snapshot = (await connect(threadId)).views[0];
  const root = snapshot.threads[threadId]!.workspace;
  const projectId = snapshot.projectFolders.find((folder) => folder.root === root)?.id;
  assert.ok(projectId);
  return { threadId, projectId };
}

function context(client: RpcClient, target: Awaited<ReturnType<typeof project>>) {
  return {
    read: (): Promise<ProjectContext> => client.request({ type: "projectContext", ...target }),
    save: ({ revision, instructions, memory, notes }: ProjectEdit): Promise<ProjectContext> =>
      client.request({
        type: "saveProjectContext",
        ...target,
        revision,
        instructions,
        memory,
        notes,
      }),
    ...thread(client, target.threadId),
  };
}

function peer(version: string, dir: string) {
  const log = join(dir, "requests.jsonl");
  return {
    async start(codexFlag = "--project-context") {
      process.env.TUKI_TEST_PROVIDER_ACP = version;
      process.env.TUKI_TEST_CONTEXT_LOG = log;
      try {
        await restartAfter(0, { codexFlag });
      } finally {
        delete process.env.TUKI_TEST_PROVIDER_ACP;
        delete process.env.TUKI_TEST_CONTEXT_LOG;
      }
    },
    async receipts() {
      return (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    },
  };
}

test("project files have one writer per revision, stay private and survive restart", async (t) => {
  const target = await project(t, "Travel");
  const { threadId } = target;
  const second = await connect(threadId, true);
  const first = context(primary, target);
  const other = context(second, target);
  const empty = await first.read();
  assert.deepEqual(await other.read(), empty);
  const initial = {
    ...empty,
    instructions: "Check connections before selecting a route",
    memory: "Prefer the overnight express",
    notes: "Compare cabins with a window",
  };
  const writes = await Promise.allSettled([
    first.save(initial),
    other.save({ ...initial, notes: "Compare cabins with a shower" }),
  ]);
  assert.equal(writes.filter((result) => result.status === "fulfilled").length, 1);
  assert.match(writes.find((result) => result.status === "rejected")!.reason.message, /reload/i);
  const saved = await other.read();
  assert.deepEqual(saved, writes.find((result) => result.status === "fulfilled")?.value);
  assert.notEqual(saved.revision, empty.revision);
  assert.equal(saved.instructions, initial.instructions);
  assert.equal(saved.memory, initial.memory);
  await primary.request({ type: "preferences", changes: { labContexts: false } });
  await assert.rejects(other.read(), /Turn on Contexts in Settings.*Lab/);
  await assert.rejects(
    other.save({ ...saved, instructions: "Do not apply this edit" }),
    /Turn on Contexts in Settings.*Lab/,
  );
  const path = (name: string) => join(saved.directory, name + ".md");
  for (const field of ["instructions", "memory", "notes"] as const) {
    assert.equal(await readFile(path(field), "utf8"), saved[field]);
  }
  await primary.request({ type: "preferences", changes: { labContexts: true } });
  await assert.rejects(first.save({ ...saved, memory: "é".repeat(16001) }), /32,000/);
  await assert.rejects(first.save({ ...saved, notes: "invalid\0text" }), /UTF-8/);
  await assert.rejects(
    first.save({ ...saved, instructions: "tuki_secret_" + crypto.randomUUID() }),
    /credential/,
  );
  await assert.rejects(
    primary.requestRaw({
      type: "saveProjectContext",
      ...target,
      revision: saved.revision,
      instructions: saved.instructions,
      memory: saved.memory,
      notes: 123456789,
    }),
    {
      message: "Invalid project context edit.",
    },
  );
  assert.deepEqual(await first.read(), saved);
  await writeFile(path("notes"), "Edited externally");
  await assert.rejects(first.save(saved), /reload/i);
  const edited = await first.read();
  assert.equal(edited.notes, "Edited externally");
  const outside = join(saved.directory, "..", "external.md");
  await writeFile(outside, "Private file");
  await unlink(path("notes"));
  await link(outside, path("notes"));
  await assert.rejects(first.read(), /unlinked/);
  await assert.rejects(first.save(edited), /unlinked/);
  assert.equal(await readFile(outside, "utf8"), "Private file");
  await unlink(path("notes"));
  await writeFile(path("notes"), edited.notes);
  const neighbor = await project(t, "Travel");
  assert.notEqual(neighbor.projectId, target.projectId);
  assert.equal((await context(primary, neighbor).read()).instructions, "");
  await assert.rejects(first.read(), /select/i);
  await assert.rejects(
    context(primary, { ...neighbor, projectId: target.projectId }).save(edited),
    /changed/i,
  );
  assert.deepEqual(await other.read(), edited);
  for (const client of [primary, second]) {
    for (const text of [edited.instructions, edited.memory, edited.notes]) {
      assert.ok(!JSON.stringify(client.views).includes(text));
    }
  }
  await restartAfter(0);
  const reopened = await connect(threadId);
  assert.deepEqual(await context(reopened, target).read(), edited);
  assert.ok(!JSON.stringify(reopened.views).includes(edited.instructions));
});

for (const version of ["v1", "v2"]) {
  test(
    version + " sends project rules with session setup and refuses unsupported delivery",
    async (t) => {
      await using files = await mkdtempDisposable(join(tmpdir(), "tuki-context-wire-"));
      const { start, receipts } = peer(version, files.path);
      await start();
      const target = await project(t, "Design " + version);
      const { threadId } = target;
      const current = context(primary, target);
      const setup = { instructions: "Review the title", replace: false, directories: [] };
      await current.act({ type: "setSetup", target: await setupTarget(threadId), setup });
      await current.act({ type: "changeProvider", provider: "codex" });
      const saved = await current.save({
        ...(await current.read()),
        instructions: "Use the local style guide",
        memory: "Private style references",
        notes: "Private draft",
      });
      assert.equal(saved.applied, false);
      await current.act({ type: "connect" });
      await t.waitFor(async () => assert.equal((await current.read()).applied, true), {
        timeout: 15000,
      });
      const [sent] = await receipts();
      assert.equal(sent.method, "session/new");
      assert.equal(sent.version, version);
      assert.equal(sent.cwd, (await connect(threadId)).views[0].threads[threadId]!.workspace);
      assert.deepEqual(sent.additionalDirectories ?? [], []);
      assert.deepEqual(
        sent.systemPrompt.content,
        [{ type: "text", text: saved.instructions + "\n\n" + setup.instructions }],
        version + " wire prompt must include project rules",
      );
      assert.notEqual(sent.systemPrompt.mode, "override");
      const before = primary.views.length;
      await current.act({ type: "submit", text: "Check the outline" });
      await t.waitFor(
        () => {
          const entries = primary.views.slice(before).flatMap((v) => v.entries?.changed ?? []);
          assert.ok(entries.some(([, e]) => e.type === "agent" && e.text === "Outline checked"));
          assert.equal(latestChat(primary, threadId)?.status, "ready");
        },
        { timeout: 15000 },
      );
      const notes = await current.save({ ...saved, notes: "Updated private draft" });
      assert.equal(notes.applied, true);
      const changed = await current.save({ ...notes, instructions: "Review the diagrams" });
      assert.equal(changed.applied, false);
      assert.equal(latestChat(primary, threadId)?.status, "ready");
      await current.act({ type: "disconnect" });
      await current.act({ type: "connect" });
      await t.waitFor(async () => assert.equal((await current.read()).applied, true), {
        timeout: 15000,
      });
      const requests = await receipts();
      assert.equal(requests.length, 2);
      assert.equal(requests[1].method, "session/resume");
      assert.equal(requests[1].sessionId, "root");
      assert.equal(requests[1].replayFrom, undefined);
      assert.equal(
        requests[1].systemPrompt.content[0].text,
        changed.instructions + "\n\n" + setup.instructions,
      );
      for (const text of [notes.memory, notes.notes]) {
        assert.ok(!JSON.stringify(requests).includes(text));
      }
      await current.act({ type: "listSessions", cursor: null });
      const listing = () => latestChat(primary, threadId)?.listing;
      await t.waitFor(() => assert.ok(listing()?.sessions.some((s) => s.sessionId === "previous")));
      await current.act({
        type: "importSession",
        listingId: listing()!.requestId,
        sessionId: "previous",
      });
      await t.waitFor(() => assert.notEqual(primary.views.at(-1)!.selected, threadId));
      const imported = context(primary, { ...target, threadId: primary.views.at(-1)!.selected });
      await t.waitFor(async () => assert.equal((await imported.read()).applied, true), {
        timeout: 15000,
      });
      const load = (await receipts()).at(-1);
      assert.equal(load.method, version === "v1" ? "session/load" : "session/resume");
      assert.equal(load.sessionId, "previous");
      if (version === "v2") assert.deepEqual(load.replayFrom, { type: "start" });
      assert.deepEqual(load.systemPrompt, requests[1].systemPrompt);
      assert.ok(!JSON.stringify(primary.views).includes(changed.instructions));
      for (const [flag, notice] of [
        ["--contexts", /does not support custom instructions/i],
        ["--reject-project-context", /could not start/i],
      ] as const) {
        await start(flag);
        const viewer = await connect(threadId);
        const next = context(viewer, target);
        const before = viewer.views.length;
        await next.act({ type: "connect" });
        await t.waitFor(
          () => {
            const entries = viewer.views.slice(before).flatMap((v) => v.entries?.changed ?? []);
            assert.ok(entries.some(([, e]) => e.type === "notice" && notice.test(e.text)));
            assert.equal(latestChat(viewer, threadId)?.status, "idle");
          },
          { timeout: 15000 },
        );
        assert.equal((await next.read()).applied, false);
        assert.ok(!JSON.stringify(viewer.views).includes(changed.instructions));
      }
      assert.equal((await receipts()).length, 4);
    },
  );
}

test("linked sessions use only project instructions, retire stale prewarms and isolate scratch", async (t) => {
  await using files = await mkdtempDisposable(join(tmpdir(), "tuki-linked-context-"));
  const { start, receipts } = peer("v2", files.path);
  await start();
  const target = await project(t, "Guide");
  const owner = context(primary, target);
  const root = join(files.path, "chapter");
  await mkdir(root);
  await primary.request({ type: "linkFolder", ...target, root });
  const rules = await owner.save({
    ...(await owner.read()),
    instructions: "Prefer a short heading",
    notes: "Keep this outline local",
  });
  const viewer = await connect(target.threadId, true);
  const fresh = async (
    command: { type: "newThread"; root: string; parentId: null } | { type: "newScratch" },
  ) => {
    const before = viewer.views.at(-1)!.selected;
    await viewer.request({ provider: "codex", draft: "Unsent outline", ...command });
    await t.waitFor(() => assert.notEqual(viewer.views.at(-1)!.selected, before));
    const threadId = viewer.views.at(-1)!.selected;
    await t.waitFor(() => assert.equal(latestChat(viewer, threadId)?.status, "ready"), {
      timeout: 15000,
    });
    return context(viewer, { ...target, threadId });
  };
  await primary.request({ type: "preferences", changes: { labContexts: false } });
  const linked = await fresh({ type: "newThread", root, parentId: null });
  const [first] = await receipts();
  assert.equal(first.cwd, root);
  assert.equal(first.systemPrompt.content[0].text, rules.instructions);
  assert.deepEqual(first.additionalDirectories ?? [], []);
  await primary.request({ type: "preferences", changes: { labContexts: true } });
  assert.deepEqual(await linked.read(), { ...rules, applied: true });
  const scratch = await fresh({ type: "newScratch" });
  await assert.rejects(scratch.read(), /changed/i);
  await assert.rejects(scratch.save(rules), /changed/i);
  const [, scratchStart] = await receipts();
  assert.notEqual(scratchStart.cwd, root);
  assert.equal(scratchStart.systemPrompt, undefined);
  const cleared = await owner.save({ ...rules, instructions: "" });
  const reopened = await connect(linked.threadId);
  assert.equal(latestChat(reopened, linked.threadId)?.status, "idle");
  assert.equal(reopened.views[0].threads[linked.threadId]?.draft, "Unsent outline");
  assert.equal(latestChat(viewer, scratch.threadId)?.status, "ready");
  const active = context(reopened, { ...target, threadId: linked.threadId });
  assert.deepEqual(await active.read(), cleared);
  await active.act({ type: "connect" });
  await t.waitFor(() => assert.equal(latestChat(reopened, linked.threadId)?.status, "ready"), {
    timeout: 15000,
  });
  const requests = await receipts();
  assert.equal(requests.length, 3);
  assert.equal(requests[2].cwd, root);
  assert.equal(requests[2].systemPrompt, undefined);
  assert.ok(!JSON.stringify(requests).includes(rules.notes));
  await active.act({ type: "disconnect" });
  await scratch.act({ type: "disconnect" });
});

test("updating instructions preserves a model already chosen in a draft", async (t) => {
  const target = await project(t, "Illustrations");
  const current = context(primary, target);
  const original = await current.read();
  await current.act({ type: "connect" });
  const options = () => latestChat(primary, target.threadId)?.options;
  await t.waitFor(() => assert.equal(options()?.[0]?.value, "demo"), { timeout: 15000 });
  await current.act({ type: "setOption", configId: "model", value: "other" });
  await t.waitFor(() => assert.equal(options()?.[0]?.value, "other"), { timeout: 15000 });
  const saved = await current.save({ ...original, instructions: "Review the cover" });
  assert.equal(saved.applied, false);
  const fresh = await connect(target.threadId);
  assert.equal(latestChat(fresh, target.threadId)?.options[0]?.value, "other");
  await current.act({ type: "disconnect" });
});

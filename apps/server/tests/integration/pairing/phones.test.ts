import assert from "node:assert/strict";
import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import type { WorkspaceCommand } from "@tuki/protocol";
import {
  useServer,
  connect,
  connectViewer,
  latestChat,
  primary,
  restartAfter,
} from "@tuki/testing/workspace-rpc";
import { createThread, exchange, phoneThreads, startPhoneHost } from "@tuki/testing/phone-host";

useServer();

const list = { type: "phones", action: "list" } as const;
const invite = { type: "phones", action: "pair" } as const;
const login = (url: string, device: string) =>
  connectViewer(new WebSocket(url, { origin: "capacitor://localhost" }), { version: 1, device });

test("revocation disconnects only the selected phone and persists after restart", async () => {
  const { desktop, socket, port, url, device, pair } = await startPhoneHost();
  await assert.rejects(exchange(url, pair), /4401/);
  const second = await exchange(url, (await desktop.request(invite)).pair);
  const other = await login(url, second);
  const {
    devices: [first, neighbor],
  } = await desktop.request(list);
  assert.ok(first && neighbor && first.id !== neighbor.id);
  const closed = once(socket, "close");
  const revoke = { type: "phones", action: "revoke", id: first.id } as const;
  const removed = await desktop.request(revoke);
  assert.deepEqual(removed.devices, [neighbor], "Revocation removes only the selected phone");
  assert.equal(removed.revoked, true);
  assert.equal((await closed)[0], 4401);
  const stale = await desktop.request(revoke);
  assert.equal(stale.revoked, false);
  assert.deepEqual(stale.devices, [neighbor]);
  assert.ok((await other.request({ type: "projects" })).root);
  await assert.rejects(login(url, device), /4401/);
  await other.close();
  await restartAfter(0, { remotePort: port });
  await assert.rejects(login(url, device), /4401/);
  const restored = await login(url, second);
  assert.deepEqual((await primary.request(list)).devices, [neighbor]);
  await restored.request({ type: "phones", action: "forget" });
  assert.deepEqual((await primary.request(list)).devices, []);
  await assert.rejects(login(url, second), /4401/);
});

test("a phone port that is already taken fails instead of hanging", async (t) => {
  const taken = createServer().listen(0, "127.0.0.1");
  t.after(() => taken.close());
  await once(taken, "listening");
  const address = taken.address();
  assert.ok(address && typeof address === "object");
  await assert.rejects(
    restartAfter(0, { remotePort: address.port }),
    /stopped before it was ready/,
  );
  await restartAfter(0);
});

test("phone enrollment is owner-only, versioned, single-use and separate from local services", async (t) => {
  const { desktop, phone, port, url, stop } = await startPhoneHost();
  t.after(stop);
  const web = await connect(undefined, true);
  await assert.rejects(web.request(invite), /requires the profile owner/);
  const project = phone.views[0].projectFolders.find((f) => f.primary);
  assert.ok(project?.id);
  assert.equal(phone.views[0].taskGraphRevision, undefined);
  for (const command of [
    {
      type: "hostResources",
      threadId: phone.views[0].selected,
      root: project.root,
    },
    {
      type: "draftTask",
      threadId: phone.views[0].selected,
      root: project.root,
      ownerId: phone.views[0].selected,
      taskId: "task",
      revision: "old",
    },
    {
      type: "editWork",
      threadId: phone.views[0].selected,
      root: project.root,
      ownerId: phone.views[0].selected,
      revision: "old",
      edit: { action: "create", title: "Denied" },
    },
    { type: "taskGraph", threadId: phone.views[0].selected, root: project.root },
    {
      type: "setTaskBlocker",
      threadId: phone.views[0].selected,
      root: project.root,
      taskId: "task",
      blockerId: "blocker",
      blocked: true,
      revision: "old",
    },
    list,
    invite,
    { type: "phones", action: "pairWorkspace", terminal: true },
    { type: "newSideChat", parentId: phone.views[0].selected, draft: "", command: null },
    { type: "saveDocument", root: ".", path: "note", expected: "", text: "" },
    {
      type: "codeCheckpoints",
      threadId: phone.views[0].selected,
      root: ".",
      action: { type: "list" },
    },
    { type: "browser" },
    {
      type: "thread",
      threadId: phone.views[0].selected,
      action: {
        type: "setAccessDefault",
        provider: "claude",
        value: "bypassPermissions",
        revision: "old",
        expected: null,
      },
    },
    {
      type: "thread",
      threadId: phone.views[0].selected,
      action: {
        type: "confirmApproval",
        value: "bypassPermissions",
        revision: "old",
      },
    },
    {
      type: "setThreadDefaults",
      root: null,
      expected: {},
      defaults: {
        approvals: { provider: "claude", value: "bypassPermissions" },
      },
    },
    { type: "clearAccessDefault", provider: "claude", revision: "old" },
    { type: "preferences", changes: { labScheduledTasks: true } },
    { type: "preferences", changes: { labThreadProfiler: true } },
    { type: "preferences", changes: { promptSuggestions: { mode: "off" } } },
    { type: "resetPreferences" },
    { type: "projectResources", projectId: project.id },
    { type: "dismissResource", projectId: project.id, revision: "old" },
    { type: "setProjectDisplay", projectId: project.id, title: "Denied" },
    { type: "addRoot", root: "." },
    {
      type: "thread",
      threadId: phone.views[0].selected,
      action: {
        type: "renameThread",
        expectedTitle: phone.views[0].threads[phone.views[0].selected]!.title,
        newTitle: "Denied",
      },
    },
    {
      type: "thread",
      threadId: phone.views[0].selected,
      action: { type: "setArchived", archived: true },
    },
    {
      type: "thread",
      threadId: phone.views[0].selected,
      action: {
        type: "setOrganization",
        revision: "old",
        state: { type: "settled" },
      },
    },
    {
      type: "thread",
      threadId: phone.views[0].selected,
      action: {
        type: "setNextModel",
        provider: "claude",
        sessionId: "old",
        selection: { model: "other" },
      },
    },
    {
      type: "thread",
      threadId: phone.views[0].selected,
      action: { type: "deleteThread" },
    },
  ] satisfies WorkspaceCommand[]) {
    await assert.rejects(phone.request(command), /unavailable on a paired phone/);
  }
  const id = phone.views[0].selected;
  assert.ok(!phone.views[0].workflows && !phone.views[0].schedules);
  const prefs = phone.views[0].preferences;
  assert.deepEqual(
    Object.keys(prefs)
      .filter((key) => key.startsWith("lab"))
      .toSorted(),
    ["labHome", "labPinnedPhrases", "labThreadProfiler"],
  );
  assert.equal(prefs.labThreadProfiler, false);
  assert.equal(prefs.promptSuggestions, undefined);
  const host = (await connect()).views[0].preferences;
  assert.equal(host.labScheduledTasks, false);
  assert.equal(host.labThreadProfiler, false);
  assert.equal(host.projectTitles?.[project.root], prefs.projectTitles?.[project.root]);
  assert.ok(desktop.views[0].threads[id]);
  const revision = phone.views[0].threads[id]!.draftRevision;
  assert.equal(typeof revision, "number");
  assert.equal(revision, desktop.views[0].threads[id]?.draftRevision);
  await phone.request({
    type: "thread",
    threadId: id,
    action: { type: "setDraft", draft: "Shared from phone", draftRevision: revision },
  });
  assert.equal(
    phone.views.findLast((view) => view.threads?.[id])?.threads?.[id]?.draftRevision,
    revision! + 1,
  );
  await assert.rejects(
    phone.request({
      type: "thread",
      threadId: id,
      action: { type: "setDraft", draft: "Late", draftRevision: revision },
    }),
    /draft changed/i,
  );
  await t.waitFor(() =>
    assert.ok(desktop.views.some((v) => v.threads?.[id]?.draft === "Shared from phone")),
  );
  const old = await desktop.request(invite);
  const next = await desktop.request(invite);
  await assert.rejects(exchange(url, old.pair), /4401/);
  await assert.rejects(exchange(url, next.pair, { version: 99 }), /4406/);
  const both = await Promise.allSettled([exchange(url, next.pair), exchange(url, next.pair)]);
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await desktop.request(list)).devices.length, 2);
  const remote = "http://127.0.0.1:" + port;
  for (const route of [
    "/",
    "/index.html",
    "/manifest.webmanifest",
    "/sw.js",
    "/icon-192.png",
    "/icon-512.png",
    "/health",
    "/admin",
    "/secret",
    "/browser",
    "/mcp",
    "/visual/sample",
    "/hooks/workflows/sample",
  ])
    assert.equal((await fetch(remote + route)).status, 404);
  // A registered GET handler would return 405 even without a built page.
  for (const route of ["/", "/assets/example.js", "/admin"]) {
    assert.equal((await fetch(remote + route, { method: "POST" })).status, 404);
  }
  const req = { version: 1, pair: (await desktop.request(invite)).pair, name: "Browser" };
  const issue = (origin: string, extra: Record<string, string> = {}) =>
    fetch(remote + "/pair", {
      method: "POST",
      body: JSON.stringify(req),
      headers: { origin, "content-type": "application/json", ...extra },
    });
  assert.equal((await issue("https://unrelated.example")).status, 403);
  const res = await issue("https://phone.example");
  assert.equal(res.status, 204);
  const cookie = res.headers.get("set-cookie");
  assert.ok(cookie);
  for (const attr of ["Secure", "HttpOnly", "SameSite=Strict", "Path=/"])
    assert.ok(cookie.includes(attr));
  const headers = { cookie: cookie.split(";")[0]! };
  assert.equal((await issue("https://phone.example", headers)).status, 409);
  assert.equal((await issue("https://phone.example")).status, 401);
  await assert.rejects(
    connectViewer(new WebSocket(url, { origin: "https://phone.example", headers }), {
      version: 1,
      device: headers.cookie.split("=")[1]!,
    }),
    /4401/,
  );
  const pwa = await connectViewer(
    new WebSocket(url, { origin: "https://phone.example", headers }),
    { version: 1, cookie: true },
  );
  assert.ok(pwa.views[0].selected);
  assert.equal(pwa.views[0].remoteAccess.workspace, false);
  assert.equal(pwa.views[0].remoteAccess.terminal, false);
  await assert.rejects(
    pwa.request({ type: "query", root: ".", query: { type: "files", path: "" } }),
    /unavailable on a paired phone/,
  );
  assert.equal(
    (
      await fetch(remote + "/pair", {
        method: "DELETE",
        headers: { origin: "https://phone.example", ...headers },
      })
    ).status,
    204,
  );
  await assert.rejects(
    connectViewer(new WebSocket(url, { origin: "https://phone.example", headers }), {
      version: 1,
      cookie: true,
    }),
    /4401/,
  );
});

test("session setup stays on the computer in phone patches and reconnects", async (t) => {
  const { desktop, phone, device, url, stop } = await startPhoneHost();
  t.after(stop);
  const threadId = desktop.views[0].selected;
  const { provider, workspace, setupRevision: revision } = desktop.views[0].threads[threadId]!;
  const target = { provider, workspace, revision };
  const setup = { instructions: "Private desktop instructions", replace: false, directories: [] };
  const edit = {
    type: "thread",
    threadId,
    action: { type: "setSetup", target, setup },
  } satisfies WorkspaceCommand;
  await assert.rejects(phone.request(edit), /unavailable on a paired phone/);
  await desktop.request(edit);
  const draft = "Review the release notes";
  await desktop.request({ type: "thread", threadId, action: { type: "setDraft", draft } });
  await t.waitFor(() => {
    const local = desktop.views.findLast((v) => v.threads?.[threadId])?.threads?.[threadId];
    assert.equal(local?.setup?.instructions, setup.instructions);
    assert.equal(local.draft, draft);
    assert.ok(phone.views.some((v) => v.threads?.[threadId]?.draft === draft));
  });
  const reconnected = await login(url, device);
  t.after(() => reconnected.close());
  assert.equal(reconnected.views[0].threads[threadId]?.draft, draft);
  for (const viewer of [phone, reconnected]) {
    assert.ok(!JSON.stringify(viewer.views).includes(setup.instructions));
    for (const view of viewer.views) {
      assert.equal(view.threads?.[threadId]?.setup, undefined);
      assert.equal(view.threads?.[threadId]?.setupRevision, undefined);
    }
  }
});

test("a delayed phone reply cannot reach a different first-turn provider", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const draft = "Unfinished words on the computer";
  const threadId = await createThread(t, desktop, draft);
  const target = { type: "thread", threadId } as const;
  await phone.request({ ...target, action: { type: "selectThread" } });
  await t.waitFor(() => assert.equal(phoneThreads(phone)[threadId]?.provider, "claude"));
  const action = { type: "sendIndependent", text: "For the original agent" } as const;
  await desktop.request({ ...target, action: { type: "changeProvider", provider: "codex" } });
  await assert.rejects(
    phone.request({ ...target, action: { ...action, expectedProvider: "claude" } }),
    /agent changed/,
    "a stale phone reply must not reach the replacement provider",
  );
  await assert.rejects(phone.requestRaw({ ...target, action }), /Invalid phone command/);
  const other = await connect(threadId);
  t.after(() => other.close());
  const state = other.views[0];
  assert.equal(state.threads[threadId]?.provider, "codex");
  assert.equal(state.threads[threadId]?.draft, draft);
  assert.deepEqual(state.outbox.queue, []);
  assert.ok(!state.entries.changed.some(([, entry]) => entry.type === "user"));
});

test("a busy thread consumes a row reply target once", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const draft = "Leave this draft intact";
  const threadId = await createThread(t, desktop, draft);
  const gate = join((await desktop.request({ type: "projects" })).root, ".hold-map");
  await writeFile(gate, "");
  t.after(() => rm(gate, { force: true }));
  const target = { type: "thread", threadId } as const;
  await desktop.request({
    ...target,
    action: { type: "sendIndependent", expectedProvider: "claude", text: "Check the path" },
  });
  const row = () => phoneThreads(phone)[threadId];
  await t.waitFor(() => assert.equal(row()?.rowPreview, "Looking at the map"), { timeout: 15000 });
  const token = row()?.replyTarget;
  assert.ok(token);
  const command = {
    ...target,
    action: { type: "quickReply", target: token, expectedProvider: "claude", text: "Add a bridge" },
  } as const;
  await phone.request(command);
  await assert.rejects(phone.requestRaw(command), /changed/);
  const observer = await connect(threadId);
  t.after(() => observer.close());
  assert.equal(observer.views[0].outbox.queue.length, 1);
  await rm(gate);
  await t.waitFor(() => assert.equal(row()?.rowPreview, "Received: Add a bridge"), {
    timeout: 15000,
  });
  const after = await connect(threadId);
  t.after(() => after.close());
  assert.equal(
    after.views[0].entries.changed.filter(([, e]) => e.type === "user" && e.text === "Add a bridge")
      .length,
    1,
  );
  assert.equal(row()?.draft, draft);
});

test("a phone can answer only the live background question and never an approval", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const draft = "Keep my notes";
  const threadId = await createThread(t, desktop, draft);
  const target = { type: "thread", threadId } as const;
  const send = (text: string) =>
    desktop.request({
      ...target,
      action: { type: "sendIndependent", expectedProvider: "claude", text },
    });
  await send("Choose a trail");
  const row = () => phoneThreads(phone)[threadId];
  await t.waitFor(() => assert.equal(row()?.rowPreview, "Which trail?"), {
    timeout: 15000,
  });
  const token = row()?.replyTarget;
  assert.ok(token);
  const action = {
    type: "quickReply",
    expectedProvider: "claude",
    target: token,
    text: "North",
  } as const;
  await assert.rejects(
    phone.requestRaw({ ...target, action: { ...action, target: null } }),
    /Invalid phone command/,
  );
  await assert.rejects(
    phone.request({
      ...target,
      action: { ...action, expectedProvider: "codex" },
    }),
    /changed/,
  );
  await assert.rejects(phone.request({ ...target, action: { ...action, text: "x" } }), /schema/);
  await phone.request({ ...target, action });
  await t.waitFor(() => assert.equal(row()?.rowPreview, "Route recorded"));
  await assert.rejects(phone.request({ ...target, action }), /changed|review/i);
  await send("approval");
  await t.waitFor(() => assert.equal(row()?.rowPreview, "Needs approval"));
  assert.equal(row()?.replyTarget, undefined);
  await assert.rejects(phone.request({ ...target, action }), /review/i);
  assert.equal(row()?.draft, draft);
  assert.equal(row()?.waiting, true);
  assert.ok(phone.views.every((view) => view.selected !== threadId));
});

test("a phone sends beside the shared draft and sees which conversations are done or settled", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const draft = "Unfinished words on the computer";
  const threadId = await createThread(t, desktop, draft);
  const act = (action: Extract<WorkspaceCommand, { type: "thread" }>["action"]) =>
    ({ type: "thread", threadId, action }) satisfies WorkspaceCommand;
  const send = act({
    type: "sendIndependent",
    expectedProvider: "claude",
    text: "Sent from the wrist",
  });
  await assert.rejects(phone.request(send), /unavailable on a paired phone/);
  await phone.request(act({ type: "selectThread" }));
  await assert.rejects(
    phone.request(act({ type: "sendIndependent", expectedProvider: "claude", text: " " })),
    /Write a message/,
  );
  await phone.request(send);
  const answered = await t
    .waitFor(() => assert.ok(phoneThreads(phone)[threadId]?.completedTurn), { timeout: 15000 })
    .then(
      () => true,
      () => false,
    );
  assert.ok(answered, "the message sent from the phone reaches the agent");
  await t.waitFor(() => assert.equal(latestChat(desktop, threadId)?.status, "ready"), {
    timeout: 5000,
  });
  const entries = desktop.views
    .filter((view) => view.selected === threadId)
    .flatMap((view) => view.entries?.changed.map(([, entry]) => entry) ?? []);
  assert.ok(entries.some((entry) => entry.type === "user" && entry.text === "Sent from the wrist"));
  assert.equal(phoneThreads(phone)[threadId]?.draft, draft);

  const revision = desktop.views.findLast((view) => view.threads?.[threadId])?.threads?.[threadId]
    ?.organizationRevision;
  assert.ok(revision);
  await desktop.request(act({ type: "setOrganization", revision, state: { type: "settled" } }));
  await t.waitFor(() => assert.equal(phoneThreads(phone)[threadId]?.organization?.type, "settled"));
});

test("a phone can only mark its own visible selection as read", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  assert.equal(phone.views[0].supportsVisibility, true);
  const threadId = await createThread(t, desktop, "Question");
  const report = { type: "visibleThreads", main: threadId, side: threadId } as const;
  await phone.request(report);
  await desktop.request({ type: "thread", threadId, action: { type: "submit", text: "Question" } });
  await t.waitFor(() => assert.ok(phoneThreads(phone)[threadId]?.unread), { timeout: 15000 });
  await phone.request(report);
  assert.equal((await connect()).views[0].threads[threadId]?.unread, true);
  await desktop.request({ type: "visibleThreads", main: threadId, side: null });
  await t.waitFor(() => assert.ok(!phoneThreads(phone)[threadId]?.unread));
  await phone.request({ type: "thread", threadId, action: { type: "selectThread" } });
  await desktop.request({ type: "visibleThreads", main: null, side: null });
  await phone.request({ type: "visibleThreads", main: threadId, side: null });
  const before = desktop.views.length;
  await desktop.request({
    type: "thread",
    threadId,
    action: { type: "submit", text: "Follow up" },
  });
  await t.waitFor(
    () => {
      assert.ok(
        desktop.views
          .slice(before)
          .some((view) =>
            view.entries?.changed.some(
              ([, entry]) => entry.type === "agent" && entry.text === "Received: Follow up",
            ),
          ),
      );
      assert.equal(latestChat(desktop, threadId)?.status, "ready");
    },
    { timeout: 15000 },
  );
  assert.ok(!(await connect()).views[0].threads[threadId]?.unread);
});

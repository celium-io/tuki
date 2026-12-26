import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { linkedHosts, startHost } from "@tuki/testing/linked-hosts";
import { WebSocket } from "ws";
import { exchange } from "@tuki/testing/phone-host";
import { thread, latestChat, connectViewer } from "@tuki/testing/workspace-rpc";
import type { BoardAction, BoardView } from "@tuki/protocol";

const box = (x: number) => ({
  type: "rectangle",
  id: "north",
  x,
  y: 20,
  width: 120,
  height: 60,
  version: 1,
});
test("two viewers joining one thread leave exactly one request across both owners", async (t) => {
  const dir = await mkdtempDisposable(join(tmpdir(), "tuki-board-joins-"));
  t.after(() => dir.remove());
  const guest = await startHost(t, "laptop", dir.path);
  const dest = guest.owner.views[0].selected;
  const second = await guest.openOwner(dest);
  t.after(() => second.close());
  async function publish(name: string, x: number) {
    const host = await startHost(t, name, dir.path);
    const threadId = host.owner.views[0].selected;
    const board = (action: BoardAction) => host.owner.request({ type: "board", threadId, action });
    await board({ type: "publish", elements: [box(x)] });
    const { invitation } = await host.manage({ action: "inviteControl" });
    const { links } = await guest.manage({
      action: "link",
      invitation: invitation!.replace("https://" + name + ".example.org", host.remote),
    });
    const link = links.find((item) => item.origin === host.remote)!;
    await t.waitFor(() => assert.ok(linkedHosts(guest.owner.views)[link.id]?.threads[threadId]), {
      timeout: 10000,
    });
    const action = {
      type: "join",
      host: link.id,
      revision: link.revision,
      thread: threadId,
    } as const;
    return { board, action, x };
  }
  const studio = await publish("studio", 10);
  const cabin = await publish("cabin", 40);
  const read = { type: "read" } as const;
  for (const other of [cabin, studio]) {
    const results = await Promise.allSettled([
      guest.owner.request({ type: "board", threadId: dest, action: studio.action }),
      second.request({ type: "board", threadId: dest, action: other.action }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    for (const result of results)
      if (result.status === "rejected")
        assert.match(String(result.reason), /changed|access ended/i);
    const accepted = results[0].status === "fulfilled" ? studio : other;
    const rejected = accepted === studio ? cabin : studio;
    assert.deepEqual(
      (await rejected.board(read)).requests,
      [],
      "The losing join must not reach the other owner",
    );
    const pending = await accepted.board(read);
    assert.equal(pending.requests.length, 1);
    await accepted.board({
      type: "grant",
      id: pending.requests[0]!.id,
      revision: pending.revision,
      access: "edit",
    });
    const active = await second.request({ type: "board", threadId: dest, action: read });
    assert.deepEqual(active.elements, [box(accepted.x)]);
    await guest.owner.request({
      type: "board",
      threadId: dest,
      action: { type: "leave", revision: active.revision },
    });
    for (const owner of [studio, cabin]) assert.deepEqual((await owner.board(read)).requests, []);
  }
});

test("one board across servers requires a control link, a specific thread and current edit access", async (t) => {
  const dir = await mkdtempDisposable(join(tmpdir(), "tuki-boards-"));
  t.after(() => dir.remove());
  const project = join(dir.path, "atlas");
  const studio = await startHost(t, "studio", project);
  const laptop = await startHost(t, "laptop", project);
  const source = studio.owner.views[0].selected;
  const client = laptop.owner;
  const { root } = await client.request({ type: "projects" });
  await client.request({ type: "newThread", root, provider: "claude", draft: "", parentId: null });
  const ready = () =>
    client.views.find(
      (v, i) => i && v.selected !== client.views[0].selected && v.chat?.workspaceTools,
    );
  await t.waitFor(() => assert.ok(ready()), { timeout: 15000 });
  const dest = ready()!.selected;
  await t.waitFor(() => assert.ok(latestChat(client, dest)?.options.length), { timeout: 15000 });
  const agent = thread(client, dest);
  await agent.act({ type: "setDraft", draft: "Review the route" });
  await agent.act({ type: "setDraft", draft: "" });
  await agent.access(true, ready()!.chat!.workspaceTools!.revision);
  const tool = (args: object) => agent.call(t, "tuki_whiteboard", args);
  const call = (host: typeof studio, threadId: string) => (action: BoardAction) =>
    host.owner.requestRaw({
      type: "board",
      threadId,
      action,
    }) as Promise<BoardView>;
  const owner = call(studio, source),
    guest = call(laptop, dest);
  const read = { type: "read" } as const;
  assert.equal((await owner(read)).state, "private");
  await owner({ type: "publish", elements: [box(10)] });
  const list = (await laptop.manage({ action: "link", invitation: await studio.invite() }))
    .links[0]!;
  const request = (host: string, revision: string) =>
    guest({ type: "join", host, revision, thread: source });
  await assert.rejects(request(list.id, list.revision), /control/i);
  await laptop.manage({
    action: "unlink",
    id: list.id,
    revision: list.revision,
  });
  const invitation = (await studio.manage({ action: "inviteControl" })).invitation!;
  const link = (
    await laptop.manage({
      action: "link",
      invitation: invitation.replace("https://studio.example.org", studio.remote),
    })
  ).links[0]!;
  await t.waitFor(() => assert.ok(linkedHosts(laptop.owner.views)[link.id]?.threads[source]), {
    timeout: 10000,
  });
  await assert.rejects(request(link.id, "old"), /control/i);
  const pending = await request(link.id, link.revision);
  assert.equal(pending.state, "pending");
  assert.equal(pending.elements, undefined);
  const review = await owner(read);
  assert.equal(review.requests[0]?.thread, dest);
  const id = review.requests[0]!.id;
  const openBoard = { type: "board", threadId: source, action: read } as const;
  const relay = await connectViewer(new WebSocket(laptop.local), {
    token: laptop.clientToken,
    target: { id: link.id, revision: link.revision },
    selected: source,
  });
  await assert.rejects(relay.request(openBoard), /unavailable/);
  await relay.close();
  const url = studio.remote.replace("http", "ws") + "/client";
  const pair = await studio.owner.request({ type: "phones", action: "pair" });
  const device = await exchange(url, pair.pair);
  const phone = await connectViewer(new WebSocket(url, { origin: "https://localhost" }), {
    version: 1,
    device,
    selected: source,
  });
  await assert.rejects(phone.request(openBoard), /unavailable/);
  await phone.close();
  const origin = "https://studio.example.org";
  const workspace = await studio.owner.request({
    type: "phones",
    action: "pairWorkspace",
    terminal: false,
  });
  const response = await fetch(studio.remote + "/pair", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ version: 1, pair: workspace.pair, name: "Browser" }),
  });
  assert.equal(response.status, 204);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const paired = await connectViewer(new WebSocket(url, { origin, headers: { cookie } }), {
    version: 1,
    cookie: true,
    selected: source,
  });
  const publicView = await paired.request(openBoard);
  assert.deepEqual(publicView.elements, [box(10)]);
  assert.deepEqual(publicView.requests, []);
  await assert.rejects(
    paired.request({
      ...openBoard,
      action: { type: "agent", revision: review.revision, access: "edit" },
    }),
    /unavailable/,
  );
  await assert.rejects(
    paired.request({
      ...openBoard,
      action: { type: "grant", id, revision: review.revision, access: "edit" },
    }),
    /unavailable/,
  );
  await paired.close();
  const view = await owner({
    type: "grant",
    id,
    revision: review.revision,
    access: "view",
  });
  const seen = await guest(read);
  assert.deepEqual(seen.elements, [box(10)]);
  assert.equal(seen.agent, "off");
  await assert.rejects(
    guest({ type: "save", revision: seen.revision, elements: [box(35)] }),
    /edit/i,
  );
  await owner({ type: "grant", id, revision: view.revision, access: "edit" });
  const before = await owner(read);
  const current = await guest(read);
  await guest({
    type: "save",
    revision: current.revision,
    elements: [box(35)],
  });
  await assert.rejects(
    owner({ type: "save", revision: before.revision, elements: [box(45)] }),
    /changed/i,
  );
  assert.match((await tool({ action: "read" })).error, /access/i);
  const granted = await guest({
    type: "agent",
    revision: (await guest(read)).revision,
    access: "edit",
  });
  assert.deepEqual((await tool({ action: "read" })).elements, [box(35)]);
  const created = await tool({
    action: "add",
    revision: granted.revision,
    shape: { type: "arrow", x: 25, y: 15, width: -20, height: 40 },
  });
  assert.ok(created.id, created.error);
  const edited = await owner(read);
  assert.equal(edited.agent, "off");
  assert.deepEqual(edited.elements?.[0], box(35));
  assert.partialDeepStrictEqual(edited.elements?.[1], {
    id: created.id,
    points: [
      [0, 0],
      [-20, 40],
    ],
  });
  const resized = await tool({
    action: "update",
    id: created.id,
    revision: created.revision,
    shape: { height: 60 },
  });
  assert.partialDeepStrictEqual((await owner(read)).elements?.[1], {
    points: [
      [0, 0],
      [-20, 60],
    ],
  });
  await tool({ action: "remove", id: created.id, revision: resized.revision });
  const latest = await owner(read);
  assert.deepEqual(latest.elements, [box(35)]);
  assert.doesNotMatch(JSON.stringify(laptop.owner.views.map((v) => v.hosts)), /north/);
  await assert.rejects(
    owner({
      type: "save",
      revision: latest.revision,
      elements: [{ ...box(10), type: "image" }],
    }),
    /invalid/i,
  );
  await assert.rejects(
    owner({
      type: "save",
      revision: latest.revision,
      elements: [{ ...box(10), roundness: { type: 1, unexpected: {} } }],
    }),
    /invalid/i,
  );
  await owner({ type: "grant", id, revision: latest.revision, access: "off" });
  assert.match((await tool({ action: "read" })).error, /access/i);
  const revoked = await guest(read);
  assert.equal(revoked.state, "unavailable");
  assert.equal(revoked.elements, undefined);
  await assert.rejects(
    guest({ type: "save", revision: granted.revision, elements: [box(80)] }),
    /access/i,
  );
  await guest({ type: "leave", revision: revoked.revision });
  const again = await request(link.id, link.revision);
  assert.equal(again.state, "pending");
  await guest({ type: "leave", revision: again.revision });
  assert.deepEqual(
    (await owner(read)).requests,
    [],
    "Withdrawing a request removes it on the owner",
  );
  assert.equal((await request(link.id, link.revision)).state, "pending");
  const newRequest = await owner(read);
  assert.equal(newRequest.requests.length, 1);
  await owner({
    type: "grant",
    id: newRequest.requests[0]!.id,
    revision: newRequest.revision,
    access: "edit",
  });
  const rejoined = await guest(read);
  assert.equal(rejoined.agent, "off");
  await guest({ type: "leave", revision: rejoined.revision });
  assert.deepEqual(
    (await owner(read)).requests,
    [],
    "Leaving removes the active grant on the owner",
  );
  assert.equal((await request(link.id, link.revision)).state, "pending");
  await studio.stop();
  const offline = await guest(read);
  assert.equal(offline.state, "unavailable");
  await guest({ type: "leave", revision: offline.revision });
  assert.equal((await guest(read)).state, "private");
  await studio.start();
  assert.equal(studio.owner.views[0].selected, source);
  assert.deepEqual((await owner(read)).elements, [box(35)]);
});

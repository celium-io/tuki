import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { exchange, startPhoneHost } from "@tuki/testing/phone-host";
import {
  useServer,
  connectViewer,
  createRpcProfile,
  latestChat,
  primary,
  requiredChat,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

test("the host notifies a registered phone through the relay and stops on revocation", async (t) => {
  const profile = createRpcProfile();
  const pushRelayFile = join(profile.path, "relay.json");
  const deliveries: unknown[] = [];
  const relay = fork(
    new URL("../../../../push-relay/tests/receiver.ts", import.meta.url),
    [pushRelayFile],
    {
      env: {},
      execArgv: [],
    },
  );
  const exited = once(relay, "exit");
  t.after(async () => {
    if (relay.connected) relay.disconnect();
    await exited;
    profile.remove();
  });
  const ready = once(relay, "message", { signal: AbortSignal.timeout(15000) });
  const [status] = await Promise.race([ready, exited]);
  assert.equal(status, "ready");
  relay.on("message", (delivery) => deliveries.push(delivery));
  const { phone, desktop, port, url, stop } = await startPhoneHost({ pushRelayFile });
  t.after(stop);
  const id = desktop.views[0].selected;
  const register = {
    type: "registerPush",
    platform: "android",
    token: "sample-registration",
  } as const;
  await assert.rejects(desktop.request(register), /Pair a phone/);
  await phone.request({ ...register, token: "old-registration" });
  await phone.request(register);
  await assert.rejects(
    phone.request({ ...register, token: "invalid/address" }),
    /Invalid push registration/,
  );
  const list = await desktop.request({ type: "phones", action: "list" });
  assert.equal(list.devices.length, 1);
  const deviceId = list.devices[0]!.id;
  assert.ok(!JSON.stringify(list).includes(register.token));

  // A sleeping phone has no socket. Its registration must survive a host restart.
  await stop();
  await restartAfter(0, { remotePort: port, pushRelayFile });
  const chat = thread(primary, id);
  const approval = [
    register.token,
    { title: "Tuki", body: "A thread needs your input." },
    { threadId: id },
  ];
  const done = [register.token, { title: "Tuki", body: "A turn finished." }, { threadId: id }];
  await chat.act({ type: "submit", text: "approval" });
  await t.waitFor(
    () => {
      assert.deepEqual(deliveries, [approval]);
      assert.equal(latestChat(primary, id)?.permissions.length, 1);
    },
    { timeout: 15000 },
  );
  const { requestId } = requiredChat(primary, id).permissions[0]!;
  await chat.act({ type: "respond", requestId, optionId: "once" });
  await t.waitFor(() => assert.deepEqual(deliveries, [approval, done]), { timeout: 15000 });
  // A second phone proves that delivery is still working after revocation.
  const { pair } = await primary.request({ type: "phones", action: "pair" });
  const device = await exchange(url, pair);
  const other = await connectViewer(new WebSocket(url, { origin: "capacitor://localhost" }), {
    version: 1,
    device,
  });
  await other.request({ ...register, token: "other-registration" });
  await other.close();
  await primary.request({ type: "phones", action: "revoke", id: deviceId });
  const before = primary.views.length;
  await chat.act({ type: "submit", text: "after revocation" });
  await t.waitFor(
    () => {
      const updates = primary.views.slice(before);
      assert.ok(
        updates.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text.includes("Received: after revocation"),
          ),
        ),
      );
      assert.equal(latestChat(primary, id)?.status, "ready");
    },
    { timeout: 15000 },
  );
  const expected = [approval, done, ["other-registration", done[1], done[2]]];
  await t.waitFor(() => assert.deepEqual(deliveries, expected), { timeout: 15000 });
  // A reminder in the same thread should reach the surviving phone exactly once.
  await primary.request({ type: "preferences", changes: { labScheduledTasks: true } });
  const { root } = await primary.request({ type: "projects" });
  const reminder = await primary.request({
    type: "createSchedule",
    spec: {
      name: "Reminder",
      prompt: "Scheduled check",
      threadId: id,
      root,
      provider: primary.views[0].threads[id]!.provider,
      timing: { type: "once", at: Date.now() + 2000 },
    },
  });
  const scheduled = [...expected, ["other-registration", done[1], done[2]]];
  await t.waitFor(
    () => {
      assert.ok(
        primary.views.some((v) =>
          v.schedules?.some((s) => s.id === reminder.id && !s.enabled && s.lastThreadId === id),
        ),
      );
      assert.ok(
        primary.views.some((v) =>
          v.entries?.changed.some(
            ([, entry]) => entry.type === "agent" && entry.text === "Received: Scheduled check",
          ),
        ),
      );
      assert.deepEqual(deliveries, scheduled);
    },
    { timeout: 15000 },
  );
  await restartAfter(0, { remotePort: port, pushRelayFile });
  const { devices } = await primary.request({ type: "phones", action: "list" });
  assert.equal(devices.length, 1);
  assert.notEqual(devices[0]!.id, deviceId);
  assert.deepEqual(deliveries, scheduled);
});

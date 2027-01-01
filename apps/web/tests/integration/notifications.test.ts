import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("a sleeping browser gets a private visible alert and a device-scoped link", async () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const shown: { title: string; options: NotificationOptions }[] = [];
  const opened: string[] = [];
  const messages: unknown[] = [];
  const tabs: unknown[] = [];
  const location = new URL("https://example.org/");
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), {
    URL,
    self: {
      location,
      addEventListener: handlers.set.bind(handlers),
      registration: {
        showNotification(title: string, options: NotificationOptions) {
          shown.push({ title, options: structuredClone(options) });
        },
      },
      clients: { matchAll: () => tabs, openWindow: (url: string) => opened.push(url) },
    },
  });
  async function fire(kind: string, event: object) {
    let task: Promise<unknown> | undefined;
    handlers.get(kind)!({
      ...event,
      waitUntil(p: Promise<unknown>) {
        task = p;
      },
    });
    await task;
  }
  for (const kind of ["approval", "completed"]) {
    await fire("push", {
      data: {
        json: () => ({
          event: { kind, id: kind, threadId: "test" },
          device: "paired",
          sound: false,
        }),
      },
    });
  }
  assert.deepEqual(
    shown.map(({ title, options }) => [title, options.body, options.silent, options.tag]),
    [
      ["Tuki", "Approval needed.", true, "tuki-approval"],
      ["Tuki", "A turn finished.", true, "tuki-completed"],
    ],
  );
  const { data } = shown[0]!.options;
  const click = (data: unknown) =>
    fire("notificationclick", { notification: { data, close() {} } });
  await click({ device: "paired", threadId: "../bad" });
  await click(data);
  tabs.push({
    url: location.href,
    focus() {},
    postMessage(value: unknown) {
      messages.push(structuredClone(value));
    },
  });
  await click(data);
  assert.deepEqual(opened, ["/#notification=paired/test"]);
  assert.deepEqual(messages, [{ type: "tuki-notification", device: "paired", threadId: "test" }]);
});

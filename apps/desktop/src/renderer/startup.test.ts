import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, mock, test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";

// Exercise the real desktop import and scheduler without mounting a workspace.
export const report = mock.fn((_message: string) => {});
export const checkAgentUpdates = mock.fn((_host: unknown) => {});
export const localHost = {};
const hooks = registerHooks({
  resolve(spec, context, next) {
    if (spec === "@tuki/client/workspace") return next(import.meta.url, context);
    if (
      spec.startsWith(".") &&
      !spec.endsWith(".ts") &&
      context.parentURL?.includes("/libs/client/src/platform/")
    )
      spec += ".ts";
    return next(spec, context);
  },
});
after(() => hooks.deregister());

function renderer(automatic = false) {
  const page = new EventTarget();
  const agents = automatic ? { automatic: async () => true } : {};
  const imported = Promise.withResolvers<boolean>();
  const request = mock.fn((_command: unknown) => imported.promise);
  Object.assign(globalThis, {
    location: { protocol: "file:" },
    window: Object.assign(page, {
      tuki: { remote: { request }, agents },
      setInterval: (fn: () => void, delay: number) => setInterval(fn, delay),
      clearInterval: (id: NodeJS.Timeout) => clearInterval(id),
    }),
  });
  report.mock.resetCalls();
  checkAgentUpdates.mock.resetCalls();
  return { page, imported, request };
}

test("desktop reports a failed import and still allows the connected workspace to open", async (t) => {
  const { initializeDesktop } = await import("./startup.ts");
  const { imported, request } = renderer();
  const start = initializeDesktop();
  await t.waitFor(() => assert.equal(request.mock.callCount(), 1));
  assert.deepEqual(request.mock.calls[0]!.arguments, [
    { type: "imported", source: "desktop-file:" },
  ]);
  imported.reject(new Error("Import unavailable"));
  await start;
  assert.match(report.mock.calls[0]!.arguments[0], /Reload to retry.*Import unavailable/);
  assert.equal(checkAgentUpdates.mock.callCount(), 0);
});

test("desktop starts update checks after import and stops them when the page closes", async (t) => {
  const { initializeDesktop } = await import("./startup.ts");
  const { page, imported, request } = renderer(true);
  const start = initializeDesktop();
  await t.waitFor(() => assert.equal(request.mock.callCount(), 1));
  assert.equal(checkAgentUpdates.mock.callCount(), 0);
  t.mock.timers.enable({ apis: ["setInterval"] });
  imported.resolve(true);
  await start;
  assert.equal(report.mock.callCount(), 0);
  assert.equal(checkAgentUpdates.mock.callCount(), 1);
  assert.equal(checkAgentUpdates.mock.calls[0]!.arguments[0], localHost);
  const interval = 6 * 60 * 60 * 1000;
  t.mock.timers.tick(interval);
  await tick();
  assert.equal(checkAgentUpdates.mock.callCount(), 2);
  page.dispatchEvent(new Event("pagehide"));
  t.mock.timers.tick(interval);
  await tick();
  assert.equal(checkAgentUpdates.mock.callCount(), 2);
});

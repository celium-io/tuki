import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createStore } from "zustand";
import type { Platform } from "../platform/platform.ts";
import {
  createHost,
  HostContext,
  hostKey,
  hostStore,
  localHost,
  perHost,
  useHost,
} from "./host.ts";

const orchard = createHost("orchard", () => ({ capabilities: { terminal: true } }) as Platform);
// Server rendering reads each store's initial state.
const useFolder = hostStore(
  perHost((host) => createStore(() => ({ root: host.id ? "/orchard" : "/trails" }))),
);

test("a view reads and controls the host that surrounds it", () => {
  Object.assign(globalThis, { window: { tuki: { capabilities: {} } } });
  function View() {
    const { capabilities } = useHost().platform;
    const root = useFolder((state) => state.root);
    return root + (capabilities.terminal ? " with terminal" : "");
  }
  const page = (host: typeof orchard) =>
    renderToStaticMarkup(createElement(HostContext, { value: host }, createElement(View)));
  assert.equal(renderToStaticMarkup(createElement(View)), "/trails");
  assert.equal(page(orchard), "/orchard with terminal");
  assert.equal(page(localHost), "/trails");
});

test("saved values with the same name stay with their host", () => {
  const edits = perHost(() => new Map<string, string>());
  edits(orchard).set("/trails", "Orchard");
  assert.equal(edits(orchard).get("/trails"), "Orchard");
  assert.equal(edits(localHost).size, 0);
  // Existing installations keep the names they already saved.
  assert.equal(hostKey(localHost, "lastThread"), "lastThread");
  assert.notEqual(hostKey(orchard, "lastThread"), hostKey(localHost, "lastThread"));
});

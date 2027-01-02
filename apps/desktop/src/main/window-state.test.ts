import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Display } from "electron";
import { windowPlacement } from "./window-state.ts";

test("restore normal bounds and maximization only on the visible desktop", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "placement-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let area = { x: -1600, y: 30, width: 1600, height: 940 };
  const display = () => ({ workArea: area, scaleFactor: 1.5 }) as Display;
  const screen = { getPrimaryDisplay: display, getDisplayMatching: display };
  const normal = { x: -1400, y: 48, width: 960, height: 670 };
  const first = windowPlacement(dir, false, screen);
  assert.equal(first.options.width, 1440);
  first.remember!({ getNormalBounds: () => normal, isMaximized: () => true });
  const hidden = windowPlacement(dir, true, screen);
  assert.equal(hidden.options.focusable, false);
  assert.equal(hidden.options.skipTaskbar, true);
  assert.equal(hidden.options.x, undefined);
  assert.equal(hidden.maximized, false);
  assert.equal(hidden.remember, undefined);
  const restored = windowPlacement(dir, false, screen);
  assert.deepEqual(restored.options, { ...normal, minWidth: 760, minHeight: 530 });
  assert.equal(restored.maximized, true);

  area = { x: 0, y: 0, width: 900, height: 600 };
  assert.deepEqual(windowPlacement(dir, false, screen).options, {
    ...area,
    minWidth: 760,
    minHeight: 530,
  });
  area = { x: 20, y: 15, width: 650, height: 420 };
  assert.deepEqual(windowPlacement(dir, false, screen).options, {
    ...area,
    minWidth: 650,
    minHeight: 420,
  });
  for (const data of ["{", JSON.stringify({ ...normal, width: -7, maximized: true })]) {
    writeFileSync(join(dir, "window.json"), data);
    const fallback = windowPlacement(dir, false, screen);
    assert.equal(fallback.maximized, false);
    assert.equal(fallback.options.width, 650);
    assert.equal(fallback.options.x, undefined);
  }
});

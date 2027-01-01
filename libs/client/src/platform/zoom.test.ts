import assert from "node:assert/strict";
import { test } from "node:test";
import { stepZoom, zoomSteps } from "./zoom.ts";

test("zoom moves one step from any existing level and always resets to actual size", () => {
  assert.equal(stepZoom(105, "zoomIn"), 110);
  assert.equal(stepZoom(105, "zoomOut"), 100);
  for (const [index, percent] of zoomSteps.entries()) {
    assert.equal(stepZoom(percent, "zoomIn"), zoomSteps[index + 1] ?? 200);
    assert.equal(stepZoom(percent, "zoomOut"), zoomSteps[index - 1] ?? 80);
    assert.equal(stepZoom(percent, "zoomReset"), 100);
  }
});

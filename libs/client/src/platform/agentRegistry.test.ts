import assert from "node:assert/strict";
import { test } from "node:test";
import { detectedAction, localAgent } from "./agentRegistry.ts";

test("local and registry accounts use the same agent capabilities", () => {
  for (const id of ["claude", "codex"]) {
    for (const agent of [id, "registry-" + id + "-acp"]) {
      assert.equal(localAgent(agent), id);
      assert.equal(localAgent(agent + "~12345678"), id);
    }
  }
  assert.equal(localAgent("registry-example~12345678"), undefined);
});

test("only saved or pending sessions need a second provider when a registry alias exists", () => {
  for (const id of ["claude", "codex"] as const) {
    const local = { id, name: "Example", enabled: false, version: "Local" };
    const registry = { ...local, id: "registry-" + id + "-acp", version: "1.0.0" };
    const draft = { provider: id };
    const history = { saved: { ...draft, sessionId: "previous" } };
    assert.equal(detectedAction([], id, { draft }), "add");
    assert.equal(detectedAction([registry], id, { draft }), undefined);
    assert.equal(
      detectedAction([registry], id, {
        other: { provider: registry.id, sessionId: "other" },
      }),
      undefined,
    );
    assert.equal(detectedAction([registry], id, history), "restore");
    assert.equal(
      detectedAction([registry], id, {
        pending: { ...draft, pendingSession: { type: "import", sessionId: "previous" } },
      }),
      "restore",
    );
    assert.equal(detectedAction([local, registry], id, history), undefined);
    assert.equal(detectedAction([local], id, history), undefined);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { starter } from "./starter.ts";

test("the starter chooses only enabled agents and prefers the project's account", () => {
  const agents = (ids: string[], preferred: string) =>
    starter(ids, preferred).steps.flatMap((s) =>
      s.run.type === "agents" ? s.run.agents.map((a) => a.provider) : [],
    );
  assert.deepEqual(agents(["single"], "codex"), ["single", "single", "single"]);
  assert.deepEqual(agents(["first", "preferred"], "preferred"), [
    "preferred",
    "first",
    "preferred",
  ]);
  assert.deepEqual(starter([], "missing").steps, []);
});

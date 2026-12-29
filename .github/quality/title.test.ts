import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseTitle, types } from "./title.ts";

function check(title?: string) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("title.ts", import.meta.url))],
    { encoding: "utf8", env: { ...process.env, PR_TITLE: title } },
  );
  return { status, output: stdout + stderr };
}

test("a typed title gives its type, scope, breaking mark and description", () => {
  assert.deepEqual(parseTitle("feat(whiteboard): keep diagrams connected (#81)"), {
    type: "feat",
    scope: "whiteboard",
    breaking: false,
    description: "keep diagrams connected (#81)",
  });
  assert.deepEqual(parseTitle("chore!: drop Node 24: it is no longer supported"), {
    type: "chore",
    scope: undefined,
    breaking: true,
    description: "drop Node 24: it is no longer supported",
  });
  for (const type of types) assert.equal(parseTitle(type + ": example")?.type, type);
  assert.equal(parseTitle("chore(deps-dev): Bump example from 1.0.0 to 2.0.0")?.scope, "deps-dev");
});

test("the pull request check rejects untyped titles without printing them", () => {
  assert.equal(check("fix(phone)!: refuse a stale pairing").status, 0);
  for (const title of [
    undefined,
    "",
    "Keep diagrams connected",
    "feature: keep diagrams connected",
    "Feat: keep diagrams connected",
    "feat keep diagrams connected",
    "feat:keep diagrams connected",
    "feat: ",
    "feat:  keep diagrams connected",
    "feat(): keep diagrams connected",
    "feat (whiteboard): keep diagrams connected",
    "feat!(whiteboard): keep diagrams connected",
    " feat: keep diagrams connected",
    'Revert "feat: keep diagrams connected"',
    "Example\nfeat: keep diagrams connected",
    // A runner reads lines that start with :: as commands.
    "::error::feat: keep diagrams connected",
  ]) {
    const { status, output } = check(title);
    assert.equal(status, 1, "Accepted " + title);
    assert.match(output, /CONTRIBUTING\.md/);
    if (title?.trim()) assert.ok(!output.includes(title), title);
  }
});

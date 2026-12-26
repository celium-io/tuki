import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { useServer, primary, restartAfter } from "@tuki/testing/workspace-rpc";

useServer();

test("agents started by a test server never write V8 coverage", async (t) => {
  // The coverage runner sets this for each test file. Set it here as well so a
  // plain test run also checks the server's agents. This process already chose
  // its own coverage directory when it started.
  const original = process.env.NODE_V8_COVERAGE;
  const unused = mkdtempDisposableSync(join(tmpdir(), "tuki-coverage-"));
  process.env.NODE_V8_COVERAGE = unused.path;
  t.after(() => {
    if (original === undefined) delete process.env.NODE_V8_COVERAGE;
    else process.env.NODE_V8_COVERAGE = original;
    unused.remove();
  });
  await restartAfter(Date.now());
  const { views, request } = primary;
  const threadId = views[0].selected;
  await request({ type: "thread", threadId, action: { type: "submit", text: "report coverage" } });
  const reply = () =>
    views
      .flatMap((v) => v.entries?.changed ?? [])
      .flatMap(([, e]) => (e.type === "agent" ? [e.text] : []))
      .find((text) => text.startsWith("Coverage "));
  await t.waitFor(() => assert.ok(reply()), { timeout: 15000 });
  assert.equal(reply(), "Coverage not inherited");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkServerCoverage, checkUiCoverage } from "../coverage.ts";

test("coverage gates reject an empty report, a lost module and a branch regression", (t) => {
  t.mock.method(console, "log", () => {});
  const complete = { count: 100, covered: 100 };
  const files = [
    "agent/submission.rs",
    "runtime/conversations/submission.rs",
    "runtime/agents/session_changes.rs",
    "runtime/agents/session_options.rs",
    "proxy.rs",
  ].map((path) => ({
    filename: "apps/server/src/" + path,
    summary: { lines: complete },
  }));
  const rust = { data: [{ files, totals: { lines: complete, regions: complete } }] };
  const node =
    "SF:src/transport/transport.ts\nLH:100\nLF:100\nBRH:80\nBRF:100\nSF:..\\web\\host.ts\nLH:2\nLF:2\nSF:..\\web\\start.ts\nLH:2\nLF:2\n";
  const ui: import("../coverage.ts").UiReport = { total: { lines: complete, branches: complete } };
  for (const name of ["Composer", "Message", "SessionDialogs", "InitialOptions", "AgentAccount"])
    ui["src/chat/" + name + ".tsx"] = { lines: complete };
  checkServerCoverage(rust, node);
  assert.throws(
    () => checkServerCoverage(rust, node.replace("host.ts", "other.ts")),
    /Missing web host/,
  );
  for (const file of ["questionForm.test.ts", "env.d.ts"])
    assert.throws(
      () => checkServerCoverage(rust, node + "SF:../../libs/client/src/chat/" + file + "\n"),
      /must exclude tests/,
    );
  checkUiCoverage(ui);
  assert.throws(
    () => checkUiCoverage({ ...ui, "libs/client/.storybook/preview.ts": { lines: complete } }),
    /Storybook configuration/,
  );
  const sessionChanges = files.find((f) => f.filename.endsWith("/session_changes.rs"));
  assert.ok(sessionChanges);
  sessionChanges.summary.lines = { count: 1000, covered: 849 };
  assert.throws(() => checkServerCoverage(rust, node), /session_changes\.rs below/);
  sessionChanges.summary.lines = complete;
  assert.throws(() => checkServerCoverage(rust, ""), /invalid coverage for Node lines/);
  assert.throws(
    () => checkServerCoverage(rust, node.replace("BRH:80", "BRH:79")),
    /Node branches below/,
  );
  const withoutPreview: typeof ui = { ...ui };
  delete withoutPreview["src/chat/InitialOptions.tsx"];
  assert.throws(() => checkUiCoverage(withoutPreview), /invalid coverage for InitialOptions/);
  ui.total.branches = { total: 0, covered: 0 };
  assert.throws(() => checkUiCoverage(ui), /invalid coverage for Storybook branches/);
  files.pop();
  assert.throws(() => checkServerCoverage(rust, node), /invalid coverage for proxy.rs/);
});

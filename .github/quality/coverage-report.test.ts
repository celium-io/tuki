import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the coverage gate accepts downloaded reports without the build or raw story counters", () => {
  using workspace = mkdtempDisposableSync(join(tmpdir(), "tuki-coverage-"));
  const dir = join(workspace.path, "coverage");
  mkdirSync(join(dir, "ui"), { recursive: true });
  const lines = { count: 4, covered: 4 };
  const sessionModules = ["runtime/agents/session_changes.rs", "runtime/agents/session_options.rs"];
  const files = [
    "agent/submission.rs",
    "runtime/conversations/submission.rs",
    ...sessionModules,
    "proxy.rs",
  ].map((path) => ({
    filename: "apps/server/src/" + path,
    summary: { lines },
  }));
  const rust = { data: [{ files, totals: { lines, regions: lines } }] };
  const ui: import("./coverage.ts").UiReport = { total: { lines, branches: lines } };
  const sessionControls = ["InitialOptions", "AgentAccount"];
  for (const name of ["Composer", "Message", "SessionDialogs", ...sessionControls])
    ui["src/chat/" + name + ".tsx"] = { lines };
  const reports = {
    "rust.json": JSON.stringify(rust),
    "node.lcov":
      "SF:src/transport/transport.ts\nLH:4\nLF:4\nBRH:4\nBRF:4\nSF:../web/host.ts\nLH:2\nLF:2\nSF:../web/start.ts\nLH:2\nLF:2\n",
    "ui/coverage-summary.json": JSON.stringify(ui),
    "ui/lcov.info": "SF:src/chat/Composer.tsx\nLH:4\nLF:4\n",
  };
  const gate = (...scope: string[]) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("check-coverage.ts", import.meta.url)), ...scope],
      {
        cwd: workspace.path,
        encoding: "utf8",
      },
    );
  for (const [file, value] of Object.entries(reports)) writeFileSync(join(dir, file), value);
  const result = gate();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Storybook branches 100\.00%/);
  assert.equal(gate("both").status, 0);
  assert.match(gate("unknown").stderr, /Invalid coverage scope/);
  for (const entry of ["host", "start"]) {
    const path = join(dir, "node.lcov");
    writeFileSync(path, reports["node.lcov"].replace("web/" + entry, "unrelated"));
    assert.match(gate("server").stderr, /Missing web .* coverage/);
    writeFileSync(path, reports["node.lcov"]);
  }
  for (const [file, value] of Object.entries(reports)) {
    const [selected, other] = file.startsWith("ui/") ? ["ui", "server"] : ["server", "ui"];
    unlinkSync(join(dir, file));
    assert.equal(gate(other).status, 0);
    assert.equal(gate(selected).status, 1);
    writeFileSync(join(dir, file), "");
    assert.equal(gate(selected).status, 1);
    writeFileSync(join(dir, file), value);
  }
  writeFileSync(join(dir, "node.lcov"), reports["node.lcov"].replace("BRH:4", "BRH:3"));
  assert.match(gate("server").stderr, /Node branches below/);
  writeFileSync(join(dir, "node.lcov"), reports["node.lcov"]);
  writeFileSync(
    join(dir, "ui/coverage-summary.json"),
    JSON.stringify({ ...ui, total: { lines, branches: { count: 4, covered: 2 } } }),
  );
  assert.match(gate("ui").stderr, /Storybook branches below/);
  writeFileSync(join(dir, "ui/coverage-summary.json"), reports["ui/coverage-summary.json"]);
  function rejectMissing(file: keyof typeof reports, name: string) {
    const path = join(dir, file);
    writeFileSync(path, reports[file].replace(name, "unrelated"));
    const result = gate();
    assert.equal(result.status, 1, name);
    assert.ok(result.stderr.includes("Missing or invalid coverage for " + name), result.stderr);
    writeFileSync(path, reports[file]);
  }
  for (const path of sessionModules) rejectMissing("rust.json", path);
  for (const name of sessionControls) rejectMissing("ui/coverage-summary.json", name);
  for (const [file, value] of Object.entries(reports)) {
    writeFileSync(join(dir, file), "");
    assert.equal(gate().status, 1, file + " must not be empty");
    writeFileSync(join(dir, file), value);
  }
});

// NYC resolves the absolute source paths captured by the instrumented stories.
// Generate portable reports on the machine that built them, from the repo root.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
execFileSync(
  process.execPath,
  [
    require.resolve("nyc/bin/nyc.js"),
    "report",
    "--temp-dir",
    "apps/desktop/storybook-coverage/raw",
    "--report-dir",
    "coverage/ui",
    "--extension",
    ".ts",
    "--extension",
    ".tsx",
    "--reporter=json-summary",
    "--reporter=lcovonly",
  ],
  { windowsHide: true, cwd: new URL("../../../", import.meta.url), stdio: "inherit" },
);

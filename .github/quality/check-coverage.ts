import { readFileSync } from "node:fs";
import { checkServerCoverage, checkUiCoverage } from "./coverage.ts";

const scope = process.argv[2] ?? "both";
if (!["both", "server", "ui"].includes(scope)) throw new Error("Invalid coverage scope");
const read = (file: string) => readFileSync("coverage/" + file, "utf8");
if (scope !== "ui") checkServerCoverage(JSON.parse(read("rust.json")), read("node.lcov"));
if (scope !== "server") {
  if (!/^SF:.+/m.test(read("ui/lcov.info"))) throw new Error("Missing Storybook LCOV data");
  checkUiCoverage(JSON.parse(read("ui/coverage-summary.json")));
}

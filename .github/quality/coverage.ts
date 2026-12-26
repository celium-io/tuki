// Use counts, never rounded percentages. Empty reports and missing high-risk
// modules must fail even when the remaining percentages look healthy.
type Counts = { covered: number; count?: number; total?: number };
interface RustReport {
  data: {
    totals: { lines: Counts; regions: Counts };
    files: { filename: string; summary: { lines: Counts } }[];
  }[];
}
type UiFile = { lines: Counts; branches?: Counts };
export type UiReport = Record<string, UiFile> & { total: UiFile };

function threshold(name: string, counts: Counts | undefined, minimum: number) {
  const { covered, count, total = count } = counts ?? {};
  if (
    total === undefined ||
    covered === undefined ||
    !Number.isInteger(total) ||
    !Number.isInteger(covered) ||
    total <= 0 ||
    covered < 0 ||
    covered > total
  )
    throw new Error("Missing or invalid coverage for " + name);
  console.log(name, ((100 * covered) / total).toFixed(2) + "%", "(" + covered + "/" + total + ")");
  if (100 * covered < minimum * total) throw new Error(name + " below " + minimum + "%");
}

export function checkServerCoverage(rust: RustReport, node: string) {
  const report = rust.data[0];
  if (!report) throw new Error("Missing Rust coverage");
  threshold("Rust lines", report.totals.lines, 70);
  threshold("Rust regions", report.totals.regions, 67);
  for (const path of [
    "agent/submission.rs",
    "runtime/conversations/submission.rs",
    "runtime/agents/session_changes.rs",
    "runtime/agents/session_options.rs",
    "proxy.rs",
  ]) {
    const file = report.files.find((f) =>
      f.filename.replaceAll("\\", "/").endsWith("/src/" + path),
    );
    threshold(path, file?.summary.lines, 85);
  }
  const totals = { LF: 0, LH: 0, BRF: 0, BRH: 0 };
  for (const [, key, value] of node.matchAll(/^(LF|LH|BRF|BRH):(\d+)$/gm))
    totals[key as keyof typeof totals] += Number(value);
  threshold("Node lines", { covered: totals.LH, total: totals.LF }, 55);
  threshold("Node branches", { covered: totals.BRH, total: totals.BRF }, 80);
  if (!/^SF:.*[\\/]transport\.ts$/m.test(node))
    throw new Error("Missing client transport coverage");
  if (!/^SF:.*[\\/]web[\\/]host\.ts$/m.test(node)) throw new Error("Missing web host coverage");
  if (!/^SF:.*[\\/]web[\\/]start\.ts$/m.test(node)) throw new Error("Missing web startup coverage");
  if (/^SF:.*\.(?:test|d)\.ts$/m.test(node))
    throw new Error("Node coverage must exclude tests and declarations");
}

export function checkUiCoverage(ui: UiReport) {
  if (Object.keys(ui).some((file) => file.split(/[\\/]/).includes(".storybook")))
    throw new Error("Storybook configuration must stay out of client coverage");
  threshold("Storybook lines", ui.total.lines, 60);
  threshold("Storybook branches", ui.total.branches, 55);
  for (const name of ["Composer", "Message", "SessionDialogs", "InitialOptions", "AgentAccount"]) {
    const file = Object.keys(ui).find((key) =>
      key.replaceAll("\\", "/").endsWith("/chat/" + name + ".tsx"),
    );
    threshold(name, file ? ui[file]?.lines : undefined, 55);
  }
}

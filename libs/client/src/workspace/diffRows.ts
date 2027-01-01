import type { ReviewFinding, ReviewSourceLine } from "@tuki/protocol";
import { compactPatch, patchRows, sameChange, type ChangedLine } from "./diffComments.ts";

export type DiffSource = {
  path: string;
  revision: string;
  load: () => Promise<{ patch: string; version?: string }>;
  verify?: (batch: object) => Promise<{ patch: string }>;
};

type TurnText = { before?: string | null; after?: string | null };

export async function turnPatch(file: TurnText) {
  const { createTwoFilesPatch } = await import("diff");
  return createTwoFilesPatch(
    "Before",
    "After",
    file.before ?? "",
    file.after ?? "",
    undefined,
    undefined,
    {
      timeout: 60,
      maxEditLength: 600,
      headerOptions: {
        includeIndex: false,
        includeUnderline: false,
        includeFileHeaders: false,
      },
    },
  );
}

// Turn selection and snapshot reads belong to the checkpoint owner. Compare
// only files entering the viewport, or explicitly included in a review.
export function turnDiffSources(
  revision: string,
  changes: readonly { path: string }[],
  compare: (path: string) => Promise<TurnText & { path: string; binary: boolean }>,
): DiffSource[] {
  return changes.map(({ path }) => ({
    path,
    revision,
    async load() {
      const file = await compare(path);
      if (file.path !== path || file.binary) throw Error("Comparison unavailable.");
      const patch = await turnPatch(file);
      if (patch === undefined) throw Error("Comparison too large.");
      return { patch };
    },
  }));
}

export type Cell = { text: string; number?: number; change?: ChangedLine; noNewline?: boolean };
export type Row = { key: number; left?: Cell; right?: Cell; hidden?: number };
export type ParsedPatch = ReturnType<typeof parsePatch>;

export function untrackedPatch(text: string) {
  if (!text) return "";
  const lines = text.replace(/\n$/, "").split("\n");
  const marker = text.endsWith("\n") ? "" : "\n\\ No newline at end of file";
  return (
    "@@ -0,0 +1," + lines.length + " @@\n" + lines.map((line) => "+" + line).join("\n") + marker
  );
}

export function parsePatch(patch: string) {
  const text = compactPatch(patch);
  const { changes, numbers } = patchRows(text);
  const byRow = new Map(changes.map((line) => [line.row, line]));
  const lines = text.split(/\r?\n/);
  if (!lines.at(-1)) lines.pop();
  const cells = lines.map((text, index) => ({
    text,
    number: numbers.get(index + 1),
    change: byRow.get(index + 1),
  }));
  return { cells, changes };
}

// Pair runs only within a single hunk. The source line is retained verbatim
// even when a different layout folds the pair into a single display row.
export function displayRows(source: Cell[], split: boolean, hideSpace: boolean): Row[] {
  // A missing newline belongs to the preceding side. Keep the original patch
  // rows for review anchors and attach markers before pairing or folding.
  let cells = source;
  if ((split || hideSpace) && source.some((cell) => cell.text.startsWith("\\"))) {
    cells = [];
    for (const cell of source) {
      const previous = cells.at(-1);
      if (previous?.change && cell.text === "\\ No newline at end of file") {
        cells[cells.length - 1] = { ...previous, noNewline: true };
      } else cells.push(cell);
    }
  }
  const rows: Row[] = [];
  const space = (text: string) =>
    text
      .slice(1)
      .trimEnd()
      .replace(/[ \t]+/g, " ");
  for (let i = 0; i < cells.length;) {
    const start = i;
    if (!cells[i]!.change || (!split && !hideSpace)) {
      rows.push({ key: i, left: cells[i++] });
      continue;
    }
    while (cells[i]?.change?.text.startsWith("-")) i++;
    const middle = i;
    while (cells[i]?.change?.text.startsWith("+")) i++;
    const removed = middle - start,
      added = i - middle;
    if (
      hideSpace &&
      removed === added &&
      cells.slice(start, middle).every((cell, j) => {
        const other = cells[middle + j]!;
        return cell.noNewline === other.noNewline && space(cell.text) === space(other.text);
      })
    ) {
      rows.push({ key: start, hidden: removed });
    } else if (split) {
      for (let j = 0; j < Math.max(removed, added); j++) {
        rows.push({
          key: start + j,
          left: j < removed ? cells[start + j] : undefined,
          right: j < added ? cells[middle + j] : undefined,
        });
      }
    } else {
      for (let j = start; j < i; j++) rows.push({ key: j, left: cells[j] });
    }
  }
  return rows;
}

export function sourceLines(
  file: DiffSource,
  patch: ParsedPatch,
  selected?: Map<number, ChangedLine>,
): ReviewSourceLine[] {
  for (const [row, anchor] of selected ?? []) {
    const current = patch.cells[row - 1]?.change;
    if (!current || !sameChange(anchor, current))
      throw Error("A selected line changed. Select the lines again before reviewing.");
  }
  return patch.cells.flatMap(({ text, number, change }) => {
    if (!number || (selected && (!change || !selected.has(change.row)))) return [];
    return [
      {
        file: file.path,
        revision: file.revision,
        line: number,
        text: text.slice(1),
        side: change ? (text.startsWith("+") ? "added" : "removed") : "context",
      },
    ];
  });
}

export function sourceChange(patch: ParsedPatch, finding: ReviewFinding) {
  const sign = finding.side === "added" ? "+" : "-";
  return patch.changes.find((c) => c.number === finding.line && c.text.startsWith(sign));
}

export function fileKey(file: Pick<DiffSource, "path" | "revision">) {
  return JSON.stringify([file.revision, file.path]);
}

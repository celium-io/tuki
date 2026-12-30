export type ChangedLine = { row: number; number: number; text: string; hunk: string };
export type DiffComment = ChangedLine & {
  id: string;
  reviewRevision: number;
  uncertain?: boolean;
  path: string;
  revision: "working" | "staged";
  comment: string;
};

// Only collapse the preamble of an ordinary single-file text diff.
export function compactPatch(patch: string) {
  if (patch.includes("\ndiff --git ")) return patch;
  return patch.replace(
    /^diff --git [^\n]+\n(?:index [0-9a-f]+\.\.[0-9a-f]+(?: 100(?:644|755))?\n)?--- [^\n]+\n\+\+\+ [^\n]+\n(?=@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/,
    "",
  );
}

// The server asks Git for a single file without renames. Only complete unified
// hunks have unambiguous source locations. CodeMirror row numbers include headers.
export function changedLines(patch: string) {
  return patchRows(patch).changes;
}

export function patchRows(patch: string) {
  const numbers = new Map<number, number>();
  const rows = patch.split(/\r?\n/);
  const result: ChangedLine[] = [];
  for (let i = 0; i < rows.length; i++) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(rows[i]!);
    if (!header) continue;
    let before = Number(header[1]);
    let after = Number(header[3]);
    const oldEnd = before + Number(header[2] ?? 1);
    const newEnd = after + Number(header[4] ?? 1);
    const start = i;
    const first = result.length;
    while (i + 1 < rows.length) {
      const text = rows[i + 1]!;
      if (text.startsWith("\\")) {
        i++;
        continue;
      }
      if (before === oldEnd && after === newEnd) break;
      const sign = text[0];
      if (sign !== "+" && sign !== "-" && sign !== " ") break;
      i++;
      numbers.set(i + 1, sign === "-" ? before : after);
      if (sign !== " ") {
        const number = sign === "+" ? after : before;
        result.push({ row: i + 1, number, text, hunk: "" });
      }
      if (sign !== "+") before++;
      if (sign !== "-") after++;
    }
    if (before !== oldEnd || after !== newEnd) {
      for (let row = start + 2; row <= i + 1; row++) numbers.delete(row);
      result.length = first;
      continue;
    }
    const hunk = rows.slice(start, i + 1).join("\n");
    for (let j = first; j < result.length; j++) result[j]!.hunk = hunk;
  }
  return { numbers, changes: result };
}

export function sameChange(a: ChangedLine, b: ChangedLine) {
  return a.number === b.number && a.text === b.text && a.hunk === b.hunk;
}

export function lineLabel(line: ChangedLine) {
  return (line.text.startsWith("+") ? "added" : "removed") + " line " + line.number;
}

export function diffSubmission(notes: DiffComment[]) {
  if (notes.length > 256) return { error: "Review up to 256 comments at a time." };
  return {
    comments: notes.map((note) => ({
      id: note.id,
      revision: note.reviewRevision,
      feedback: diffFeedback([note]),
    })),
  };
}

export function diffFeedback(
  comments: Omit<DiffComment, "id" | "reviewRevision">[],
  repository?: string,
) {
  const feedback = comments.map(
    ({ path, revision, number, text, comment }) =>
      `${path}:${number} (${revision}, ${text.startsWith("+") ? "added" : "removed"})\n> ${text}\n${comment}`,
  );
  return [repository && "Repository: " + repository, ...feedback].filter(Boolean).join("\n\n");
}

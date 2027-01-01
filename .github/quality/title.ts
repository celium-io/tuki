export const types = [
  "feat",
  "fix",
  "perf",
  "docs",
  "refactor",
  "test",
  "build",
  "ci",
  "chore",
  "style",
  "revert",
] as const;

// Squash merges make the pull request title the commit subject on main.
const pattern = new RegExp("^(" + types.join("|") + ")(?:\\(([^()\\s]+)\\))?(!?): (\\S.*)$");

export function parseTitle(title: string) {
  const [, type, scope, mark, description] = pattern.exec(title) ?? [];
  if (!type || !description) return;
  return { type: type as (typeof types)[number], scope, breaking: mark === "!", description };
}

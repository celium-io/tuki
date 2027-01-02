const shortcuts = new Map([
  ["allow_once", "A"],
  ["allow_always", "Shift+A"],
  ["reject_once", "D"],
  ["reject_always", "Shift+D"],
]);

// Several options can have the same kind but different scopes. Don't let
// their order decide which one gets the mnemonic.
export function approvalKeys(options: readonly { kind: string }[], hostWrite: boolean) {
  const available = new Map(shortcuts);
  if (hostWrite) available.delete("reject_once");
  const seen = new Set<string>();
  for (const { kind } of options) {
    if (seen.has(kind)) available.delete(kind);
    seen.add(kind);
  }
  const count = options.filter(({ kind }) => !available.has(kind)).length;
  // Equal widths keep a partial number from focusing a different grant.
  const width = String(count).length;
  let number = 0;
  return options.map(({ kind }) => available.get(kind) ?? String(++number).padStart(width, "0"));
}

// These are host paths, even when the browser runs on another OS. Never put a
// drive, network share or absolute folder in a draft shared with other viewers.
export function checkoutPath(workspace: string, root: string): string | undefined {
  const windows = /^[a-z]:[/\\]/i.test(workspace);
  const parts = (path: string) => {
    if (windows) path = path.replaceAll("\\", "/");
    if (
      !(windows ? /^[a-z]:\//i : /^\/(?!\/)/).test(path) ||
      /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(path)
    )
      return;
    const folders = path.replace(/\/$/, "").split("/");
    if (folders.slice(1).some((name) => !name || name === "." || name === "..")) return;
    return folders;
  };
  const from = parts(workspace);
  const to = parts(root);
  if (!from || !to) return;
  let common = 0;
  while (common < from.length && from[common] === to[common]) common++;
  // A mounted home directory can fall anywhere along the route to the checkout.
  if (common < 2 || to.slice(common - 1, -1).some((name) => /^(home|users)$/i.test(name))) return;
  const down = to.slice(common);
  if (common === from.length) return down.length ? "./" + down.join("/") : undefined;
  return [...from.slice(common).map(() => ".."), ...down].join("/");
}

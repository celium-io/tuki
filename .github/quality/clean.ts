// Delete what this checkout generated. Ownership comes from the location or
// from a marker naming the checkout. Never infer it from a folder's age or name.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

// Dependencies and Moon's archives stay because later work in the checkout needs them.
export const outputs = [
  "target",
  "coverage",
  "playwright-report",
  "test-results",
  "apps/cli/out",
  "apps/desktop/out",
  "apps/desktop/release",
  "apps/desktop/test-results",
  "apps/docs/dist",
  "apps/mobile/android/.gradle",
  "apps/mobile/android/app/build",
  "apps/mobile/android/build",
  "apps/mobile/android/companion/build",
  "apps/mobile/android/wear/build",
  "apps/mobile/dist",
  "apps/mobile/out",
  "apps/mobile/public",
  "apps/web/dist",
  "apps/website/dist",
  "e2e/playwright-report",
  "e2e/test-results",
  "libs/client/storybook-coverage",
  "libs/client/storybook-static",
];
const marker = ".tuki-worktree";
const lock = ".tuki-mutation-lock";
const prefix = "tuki-task-";
const removal = { recursive: true, force: true, maxRetries: 8, retryDelay: 150 } as const;

function checkoutRoot(cwd: string) {
  const root = realpathSync.native(cwd);
  const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  if (realpathSync.native(top.trim()) !== root)
    throw new Error("Run this command from the root of a checkout");
  return root;
}

// macOS nests its temporary directory so deeply that another level exceeds the
// length limit for the sockets Chromium opens there.
function tempBase() {
  const base = process.env.TUKI_TASK_TEMP_BASE;
  return base || (process.platform === "darwin" ? "/tmp" : tmpdir());
}

// Return the checkout named by the marker. Anything unreadable has no known owner.
function owner(folder: string) {
  try {
    const stat = lstatSync(folder);
    // Other accounts can write to a shared temporary directory.
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) return;
    const file = join(folder, marker);
    if (lstatSync(file).isFile()) return readFileSync(file, "utf8");
  } catch {
    return;
  }
}

function tempName(root: string) {
  return prefix + createHash("sha256").update(root).digest("hex").slice(0, 8);
}

function tempFolder(root: string, base: string) {
  base = realpathSync.native(base);
  for (let parent = base; ; parent = dirname(parent)) {
    if (lstatSync(join(parent, ".git"), { throwIfNoEntry: false }))
      throw new Error("Choose a temporary directory outside Git checkouts. Nothing was removed.");
    if (dirname(parent) === parent) break;
  }
  // The caller may run inside a folder owned by this checkout or another one.
  // Nesting would let either checkout delete the other's files.
  while (dirname(base) !== base && owner(base) !== undefined) base = dirname(base);
  const folder = join(base, tempName(root));
  if (existsSync(folder) && owner(folder) !== root)
    throw new Error(folder + " belongs to another checkout. Check it before continuing.");
  return folder;
}

export function taskTemp(cwd = process.cwd(), base = tempBase()) {
  const root = checkoutRoot(cwd);
  const folder = tempFolder(root, base);
  if (existsSync(folder)) return folder;
  // Publish the folder only once it has its marker.
  const draft = mkdtempSync(folder + ".new-");
  writeFileSync(join(draft, marker), root);
  try {
    renameSync(draft, folder);
  } catch (error) {
    rmSync(draft, removal);
    if (owner(folder) !== root) throw error;
  }
  return folder;
}

function alive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("Invalid process ID");
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

// A server can still be writing a record that was created moments ago.
function live(file: string) {
  try {
    const text = readFileSync(file, "utf8");
    return alive(basename(file) === lock ? Number(text) : JSON.parse(text).pid);
  } catch {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    return !!stat && Date.now() - stat.mtimeMs < 60_000;
  }
}

// Windows can move a running program with its folder. Windows and Linux both
// refuse to open one for writing. Closing it again leaves the file unchanged.
function running(file: string) {
  try {
    if (process.platform === "win32") {
      if (!/\.(?:exe|dll|node)$/i.test(file)) return false;
    } else if (!(lstatSync(file).mode & 0o100)) return false;
    closeSync(openSync(file, "r+"));
  } catch (error) {
    return ["ETXTBSY", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
  return false;
}

function requireIdle(folder: string, worktrees: string[]) {
  const nested = worktrees.find((path) => (path + sep).startsWith(folder + sep));
  if (nested)
    throw new Error("Remove the worktree at " + nested + " with Git first. Nothing was removed.");
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    // Test fixtures own folders for repositories inside the folder being removed.
    const from = entry.name === marker && entry.parentPath !== folder && owner(entry.parentPath);
    if (from && existsSync(from) && !from.startsWith(folder + sep))
      throw new Error(
        entry.parentPath + " belongs to the checkout at " + from + ". Nothing was removed.",
      );
    if ([lock, "running.json"].includes(entry.name) && live(file))
      throw new Error("Stop the process recorded in " + file + " first. Nothing was removed.");
    if (running(file)) throw new Error(file + " is in use. Stop it first. Nothing was removed.");
  }
}

function linkedWorktrees(root: string) {
  return execFileSync("git", ["worktree", "list", "--porcelain", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((line) => line.startsWith("worktree ") && existsSync(line.slice(9)))
    .map((line) => realpathSync.native(line.slice(9)));
}

// An unmounted drive leaves a missing or empty parent directory.
function provenGone(path: string) {
  const parent = dirname(path);
  return existsSync(parent) && readdirSync(parent).length > 0;
}

const setAside = (folder: string) =>
  folder.replace(/\.removing-\d+$/, "") + ".removing-" + process.pid;

// Set the folder aside first. A file in use then keeps all of it on Windows.
// Keep the marker until last so an interrupted removal can still be attributed.
function removeTemp(folder: string) {
  const moved = setAside(folder);
  renameSync(folder, moved);
  for (const name of readdirSync(moved)) if (name !== marker) rmSync(join(moved, name), removal);
  rmSync(moved, removal);
}

// Move every folder or none. Windows refuses to move a folder with open files,
// so a build in progress keeps all of its output.
export function moveAll(moves: [string, string][]) {
  const moved: [string, string][] = [];
  for (const [from, to] of moves) {
    try {
      renameSync(from, to);
      moved.push([from, to]);
    } catch (cause) {
      const stranded = moved.filter(([old, current]) => {
        try {
          renameSync(current, old);
          return false;
        } catch {
          return true;
        }
      });
      const note = stranded.length
        ? "These folders could not return: " +
          stranded.map((pair) => pair.join(" is at ")).join(", ")
        : "Nothing was removed.";
      throw new Error(from + " is in use. " + note, { cause });
    }
  }
}

export function requireLocalDirectory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || realpathSync.native(path) !== path)
    throw new Error(path + " is a link or not a directory. Nothing was removed.");
  return true;
}

export function clean(cwd = process.cwd(), base = tempBase()) {
  const root = checkoutRoot(cwd);
  const temp = tempFolder(root, base);
  const folders = outputs.map((path) => join(root, path)).filter(requireLocalDirectory);
  const cache = join(root, ".moon/cache");
  // A shared cache could contain another checkout's interrupted removal.
  requireLocalDirectory(join(root, ".moon"));
  const leftovers = requireLocalDirectory(cache)
    ? readdirSync(cache)
        .filter((name) => /^removing-[a-zA-Z0-9]{6}$/.test(name))
        .map((name) => join(cache, name))
        .filter(requireLocalDirectory)
    : [];
  const sources = [...folders, ...leftovers];
  if (
    sources.length &&
    execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...sources],
      { cwd: root, encoding: "utf8" },
    )
  )
    throw new Error(
      "Generated folders contain tracked files or unignored work. Nothing was removed.",
    );
  const worktrees = linkedWorktrees(root);
  for (const folder of existsSync(temp) ? [...sources, temp] : sources)
    requireIdle(folder, worktrees);

  if (sources.length) mkdirSync(cache, { recursive: true });
  const holding = sources.length ? mkdtempSync(join(cache, "removing-")) : undefined;
  const moves = sources.map((from, index): [string, string] => [
    from,
    join(holding!, String(index)),
  ]);
  if (existsSync(temp)) moves.push([temp, setAside(temp)]);
  try {
    moveAll(moves);
  } catch (error) {
    // Only an empty folder goes here. Output that could not return stays.
    if (holding && !readdirSync(holding).length) rmSync(holding, removal);
    throw error;
  }
  try {
    if (holding) rmSync(holding, removal);
  } catch (cause) {
    throw new Error("Could not finish deleting " + holding + ". Run this again.", { cause });
  }
  const removed = [...sources];
  const kept: [string, string][] = [];

  // Finish this checkout's folder, including one left by an interrupted run.
  // A checkout removed without this command also leaves its folder behind.
  for (const name of readdirSync(dirname(temp))) {
    const folder = join(dirname(temp), name);
    // A new caller can recreate the live folder after we moved ours aside.
    if (folder === temp) continue;
    const from = name.startsWith(prefix) ? owner(folder) : undefined;
    if (!from || !isAbsolute(from) || (from !== root && existsSync(from))) continue;
    if (from !== root && !provenGone(from)) {
      kept.push([folder, "Cannot confirm that " + from + " was removed"]);
      continue;
    }
    if (name.replace(/(?:\.new-[a-zA-Z0-9]{6})?(?:\.removing-\d+)?$/, "") !== tempName(from))
      continue;
    try {
      requireIdle(folder, worktrees);
      removeTemp(folder);
      removed.push(folder === setAside(temp) ? temp : folder);
    } catch (error) {
      const left = existsSync(folder) ? folder : setAside(folder);
      kept.push([left, error instanceof Error ? error.message : String(error)]);
    }
  }
  for (const key of ["CARGO_TARGET_DIR", "CARGO_LLVM_COV_TARGET_DIR"]) {
    const value = process.env[key];
    if (!value) continue;
    const path = relative(root, resolve(root, value));
    if (path.startsWith("..") || isAbsolute(path))
      kept.push([resolve(root, value), key + " points outside this checkout"]);
  }
  return { removed, kept };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "temp"))
    throw new Error("Expected no argument or temp");
  if (args.length) console.log(taskTemp());
  else {
    const { removed, kept } = clean();
    for (const path of removed) console.log("Removed " + path);
    for (const [path, reason] of kept) console.log("Kept " + path + ". " + reason);
    if (!removed.length && !kept.length) console.log("Nothing to clean.");
  }
}

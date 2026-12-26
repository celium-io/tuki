import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { localProviders } from "@tuki/client/shared/agentRegistry";

const windows = process.platform === "win32";

// A GUI launch doesn't always inherit the user's terminal PATH.
function searchPath() {
  const dirs = process.env.PATH?.split(delimiter) ?? [];
  dirs.push(join(homedir(), ".local", "bin"));
  if (windows && process.env.APPDATA) dirs.push(join(process.env.APPDATA, "npm"));
  if (process.platform === "darwin") dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  return dirs;
}

async function file(path: string, executable = true) {
  try {
    if (!(await stat(path)).isFile()) return;
    if (executable && !windows) await access(path, constants.X_OK);
    return await realpath(path);
  } catch {
    return;
  }
}

// A Windows npm shim cannot be spawned directly. Never interpret a batch file
// or pass a path through a shell. Resolve only the known package entry points.
async function npmTarget(dir: string, name: string) {
  if (!(await file(join(dir, name + ".cmd")))) return;
  const modules = basename(dir) === ".bin" ? join(dir, "..") : join(dir, "node_modules");
  if (name === "claude") return file(join(modules, "@anthropic-ai/claude-code/bin/claude.exe"));
  if (name === "codex") {
    const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
    const pkg = "@openai/codex-win32-" + process.arch;
    const vendor = join("vendor", arch + "-pc-windows-msvc");
    for (const root of [
      join(modules, "@openai/codex/node_modules", pkg),
      join(modules, pkg),
      join(modules, "@openai/codex"),
    ]) {
      for (const subdir of ["bin", "codex"]) {
        const path = await file(join(root, vendor, subdir, "codex.exe"));
        if (path) return path;
      }
    }
    return;
  }
  return file(join(modules, "@agentclientprotocol", name, "dist/index.js"), false);
}

// Detection only checks the filesystem. No --version, shell, login or network
// request runs before the user chooses a provider.
export async function localAgents(search = searchPath()) {
  const dirs = new Set(search.filter((dir) => isAbsolute(dir) && !/[\r\n]/.test(dir)));
  async function find(name: string) {
    for (const dir of dirs) {
      const bin = await file(join(dir, name + (windows ? ".exe" : "")));
      if (bin) return bin;
      if (windows && name !== "node") {
        const target = await npmTarget(dir, name);
        if (target) return target;
      }
    }
  }
  const found = await Promise.all(
    localProviders.map(async ({ id, name, adapter, registry }) => {
      const [cli, path] = await Promise.all([find(id), find(adapter)]);
      let command: string[] | undefined;
      if (path && /\.[cm]?js$/i.test(path)) {
        const node = await find("node");
        if (node) command = [node, path];
      } else if (path) command = [path];
      return { id, name, registry, cli, command };
    }),
  );
  return found.filter((agent) => agent.cli || agent.command);
}

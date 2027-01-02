import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Integration, coverage and Playwright can start in different workspace packages.
const root = join(import.meta.dirname, "../..");
export const desktopDir = join(root, "apps/desktop");
export const startWeb = join(root, "apps/web/start.ts");
export const webHost = join(root, "apps/web/host.ts");
export const peersDir = join(import.meta.dirname, "peers");
export const promptPeer = join(peersDir, "prompt.ts");
export const peer = join(peersDir, "agent.ts") as `${string}.ts`;
export const reviewPeer = join(peersDir, "review.ts");
export const githubPeer = join(peersDir, "github.ts");

// A single review runs many CLI processes. Strip the types once, keeping each
// invocation in a fresh process with its own arguments, stdin and exit status.
export function prepareGithubPeer() {
  const source = stripTypeScriptTypes(readFileSync(githubPeer, "utf8"));
  const dir = mkdtempDisposableSync(join(tmpdir(), "tuki-gh-"));
  const path = join(dir.path, "github.mjs");
  try {
    writeFileSync(path, source);
    return { path, [Symbol.dispose]: () => dir.remove() };
  } catch (error) {
    dir.remove();
    throw error;
  }
}

export const serverBinary =
  process.env.TUKI_SERVER_BIN ||
  join(
    process.env.CARGO_TARGET_DIR || join(root, "target"),
    "debug",
    process.platform === "win32" ? "tuki-server.exe" : "tuki-server",
  );

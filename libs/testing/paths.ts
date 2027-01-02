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
export const serverBinary =
  process.env.TUKI_SERVER_BIN ||
  join(
    process.env.CARGO_TARGET_DIR || join(root, "target"),
    "debug",
    process.platform === "win32" ? "tuki-server.exe" : "tuki-server",
  );

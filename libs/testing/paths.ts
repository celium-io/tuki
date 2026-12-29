import { join } from "node:path";

// Integration, coverage and Playwright can start in different workspace packages.
const root = join(import.meta.dirname, "../..");
export const desktopDir = join(root, "apps/desktop");
export const startWeb = join(root, "apps/web/start.ts");
export const webHost = join(root, "apps/web/host.ts");
export const serverTests = join(root, "apps/server/tests");
export const peer = join(import.meta.dirname, "peers/agent.ts") as `${string}.ts`;
export const appPeer = join(import.meta.dirname, "peers/app.ts");
export const githubPeer = join(import.meta.dirname, "peers/github.ts");
export const serverBinary =
  process.env.TUKI_SERVER_BIN ||
  join(
    process.env.CARGO_TARGET_DIR || join(root, "target"),
    "debug",
    process.platform === "win32" ? "tuki-server.exe" : "tuki-server",
  );

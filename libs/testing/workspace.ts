import { execFileSync } from "node:child_process";
import type { WorkspaceQuery, WorkspacePage, GitAction } from "@tuki/protocol";
import { serverBinary } from "./paths.ts";
import { run } from "./server.ts";
export const readWorkspace = <Q extends WorkspaceQuery>(root: string, query: Q) =>
  run<Extract<WorkspacePage, { type: Q["type"] }>>(root, { type: "query", root, query });
export const applyGitAction = (root: string, action: GitAction) =>
  run(root, { type: "git", root, action });

export function backup(root: string, ...args: string[]) {
  return JSON.parse(
    execFileSync(serverBinary, ["--backup", ...args], {
      env: { ...process.env, TUKI_DATA_DIR: root, TUKI_TOKEN: crypto.randomUUID() },
      windowsHide: true,
      timeout: 10000,
      stdio: "pipe",
      encoding: "utf8",
    }),
  );
}

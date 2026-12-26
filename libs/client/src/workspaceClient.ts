/// <reference types="vite/client" />
import { lazy } from "react";
export { platform } from "./transport/transport";
export { promptPrefix } from "./chat/promptLink";
export { localHost, report } from "./host/host";
export { checkAgentUpdates } from "./agents/agents";
export type { Native } from "./platform/view";

// The paired browser can mount the workspace on its existing socket and React root.
export const PairedWorkspace = lazy(async () => ({ default: (await import("./app/App")).App }));

// Defer the workspace and its styles until a shell has a connection to open.
export async function startWorkspace(onConnected?: (workspace?: string) => Promise<void>) {
  const { mount } = await import("./main");
  await mount(onConnected);
}

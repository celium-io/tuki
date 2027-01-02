/// <reference types="vite/client" />

import { recoverable } from "./host/recovery";
export { platform } from "./transport/transport";
export { promptPrefix } from "./chat/promptLink";
export { localHost, report } from "./host/host";
export { hasUnsavedEdits } from "./host/editorDrafts";
export { checkAgentUpdates } from "./agents/agents";
export type { Native } from "./platform/view";

// The paired browser can mount the workspace on its existing socket and React root.
export const PairedWorkspace = recoverable(async () => ({
  default: (await import("./app/App")).App,
}));

// Before React mounts there is no boundary to catch a missing startup chunk.
export async function loadEntry<T>(load: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await load();
    } catch {
      const root = document.getElementById("root")!;
      const retry = document.createElement("button");
      retry.textContent = "Retry";
      const reload = document.createElement("button");
      reload.textContent = "Reload";
      reload.onclick = () => location.reload();
      const message = document.createElement("p");
      message.role = "alert";
      message.textContent = "Tuki couldn’t load. Check your connection or reload after an update.";
      root.replaceChildren(message, retry, reload);
      await new Promise<void>((resolve) => {
        retry.onclick = () => {
          retry.disabled = true;
          resolve();
        };
      });
    }
  }
}

// Defer the workspace and its styles until a shell has a connection to open.
export async function startWorkspace(onConnected?: (workspace?: string) => Promise<void>) {
  const { mount } = await loadEntry(() => import("./main"));
  await mount(onConnected);
}

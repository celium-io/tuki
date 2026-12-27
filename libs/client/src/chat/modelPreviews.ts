import type { View } from "../platform/view";
import type { InstalledAgent } from "../platform/session";
import { useEffect } from "react";
import { useAgents } from "../agents/agents";
import { useChats } from "./state";
import { hostStore, useHost } from "../host/host";

export const useModelPreviews = hostStore((host) => host.modelPreviews);

export type Providers = NonNullable<View["modelPreviews"]>["providers"];

export function previewFor(previews: Providers | undefined, agent?: InstalledAgent) {
  if (!agent?.enabled) return [];
  const preview = previews?.[agent.id];
  return preview && preview.revision === (agent.revision ?? null) ? preview.options : [];
}

export function usePreloadModels(threadId?: string, workspace?: string) {
  const host = useHost();
  const agents = useAgents((state) => state.all);
  const disconnected = useChats((state) => state.disconnected);
  const liveProvider = useChats((state) =>
    threadId && state.chats[threadId]?.options.some((option) => option.id === "model")
      ? state.threads[threadId]?.provider
      : undefined,
  );
  useEffect(() => {
    if (!host.platform.capabilities.configureAgents || !threadId || !workspace || disconnected)
      return;
    for (const agent of agents) {
      if (!agent.enabled || agent.id === liveProvider) continue;
      // Older hosts and agents without discovery retain the manual start path.
      void host.platform.remote
        .request({ type: "preloadModels", threadId, provider: agent.id })
        .catch(() => {});
    }
  }, [agents, threadId, workspace, disconnected, liveProvider]);
}

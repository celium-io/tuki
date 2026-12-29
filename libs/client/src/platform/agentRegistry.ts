import valid from "semver/functions/valid.js";
import gt from "semver/functions/gt.js";
import { agentOf, type InstalledAgent } from "./session.ts";
import type { Thread } from "../model/model";

// Keep conversation IDs stable when a provider is selected for the first time.
// Older registry installations keep their original ID on every update.
export const localProviders = [
  { id: "claude", name: "Claude Code", registry: "claude-acp", adapter: "claude-agent-acp" },
  { id: "codex", name: "Codex", registry: "codex-acp", adapter: "codex-acp" },
] as const;

export function localAgent(provider: string) {
  const id = agentOf(provider);
  return localProviders.find((item) => id === item.id || id === "registry-" + item.registry)?.id;
}

export function providerIdForRelease(id: string) {
  return localProviders.find((provider) => provider.registry === id)?.id ?? "registry-" + id;
}

export function registryInstallation(agents: InstalledAgent[], release: string, revision?: string) {
  // The revision belongs to the exact row the user selected, even on a profile
  // that already contains both the original and the current provider ID.
  const matches = (id: string) =>
    agents.find(
      (agent) => agent.id === id && (revision === undefined || agent.revision === revision),
    );
  return matches("registry-" + release) ?? matches(providerIdForRelease(release));
}

export interface DetectedAgent {
  id: (typeof localProviders)[number]["id"];
  name: string;
  cli: boolean;
  adapter: boolean;
}

export function detectedAction(
  agents: InstalledAgent[],
  id: DetectedAgent["id"],
  threads: Record<string, Pick<Thread, "provider" | "sessionId" | "pendingSession">>,
) {
  const provider = localProviders.find((item) => item.id === id);
  if (!provider || agents.some((agent) => agent.id === id)) return;
  if (!registryInstallation(agents, provider.registry)) return "add";
  // A previously bundled provider and an explicit registry install can have
  // different session histories. A blank draft doesn't need a second install.
  if (
    Object.values(threads).some(
      (thread) => thread.provider === id && (thread.sessionId || thread.pendingSession),
    )
  )
    return "restore";
}

export function stableVersion(version: string) {
  return valid(version) === version && !version.includes("-");
}

export function newerRelease(current: string, candidate: string) {
  // A changed vendor label has no reliable ordering. Offer it only for manual review.
  return valid(current) && valid(candidate) ? gt(candidate, current) : current !== candidate;
}

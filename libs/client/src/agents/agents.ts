import { agentOf, type InstalledAgent, type RegistryEntry } from "../platform/session.ts";
import { providerIdForRelease } from "../platform/agentRegistry.ts";
import { newerRelease, stableVersion } from "../platform/agentVersions.ts";
import { hostStore, type Host } from "../host/host.ts";

const builtins: InstalledAgent[] = [
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "Codex" },
].map(({ id, name }) => ({
  id,
  name,
  version: "Configured",
  enabled: true,
  account: { agent: id, agentName: name, name: "Default", revision: null },
}));
export interface AgentState {
  all: InstalledAgent[];
  builtinProviders: string[] | null;
  releases: RegistryEntry[];
  installing?: { id: string; progress: import("../platform/view").InstallProgress };
  updating?: boolean;
  checking: boolean;
  lastCheck?: number;
  checkError?: string;
}
export const useAgents = hostStore((host) => host.agents);
// Registry refreshes retain the host's configuration. Older hosts omit it.
export function setInstalled(
  host: Host,
  agents: InstalledAgent[],
  builtinProviders = host.agents.getState().builtinProviders,
) {
  const configured = builtinProviders
    ? builtins.filter((a) => builtinProviders.includes(a.id))
    : builtins;
  host.agents.setState({
    all: [
      // The host sends its own agents only when their accounts have names.
      ...configured.filter((builtin) => !agents.some((agent) => agent.id === builtin.id)),
      ...agents,
    ],
    builtinProviders,
  });
}
export function providerName(id: string, all: InstalledAgent[]) {
  const agent = agentOf(id);
  const known = all.find((a) => a.id === id);
  if (known) return known.name;
  const name =
    all.find((a) => a.id === agent)?.account?.agentName ??
    builtins.find((a) => a.id === agent)?.name ??
    agent.replace(/^registry-/, "");
  return agent === id ? name : name + " · Removed account";
}

export function threadAccount(all: InstalledAgent[], provider: string) {
  const account = all.find((row) => row.id === provider)?.account;
  return account && all.some((row) => row.id !== provider && row.account?.agent === account.agent)
    ? account
    : undefined;
}

/** Names providers as the surrounding host does. Two hosts can use one ID for different accounts. */
export function useProviderName() {
  const all = useAgents((state) => state.all);
  return (id: string) => providerName(id, all);
}
/** Names the agents someone must turn on before saved work can start. */
export function missingAgents(ids: string[], all: InstalledAgent[]) {
  const names = ids
    .filter((id) => !all.some((agent) => agent.id === id && agent.enabled))
    .map((id) => providerName(id, all));
  return new Intl.ListFormat("en").format(new Set(names));
}
export function useMissingAgents() {
  const all = useAgents((state) => state.all);
  return (ids: string[]) => missingAgents(ids, all);
}
export function useProviderColor() {
  const all = useAgents((state) => state.all);
  return (id: string) => providerColor(id, all);
}

export interface AgentGroup {
  agent: InstalledAgent;
  /** The agent's first account, then the added ones. Empty when it can keep only one. */
  accounts: InstalledAgent[];
}
export function agentGroups(all: InstalledAgent[]): AgentGroup[] {
  return all
    .filter((agent) => agentOf(agent.id) === agent.id)
    .map((agent) => ({
      agent,
      accounts: agent.account ? all.filter((other) => agentOf(other.id) === agent.id) : [],
    }));
}

/** What an agent last reported about its sign-in. */
export function signInStatus(state: string | null | undefined) {
  if (!state) return { signedOut: false, text: "Sign-in not checked yet" };
  if (state === "unauthenticated") return { signedOut: true, text: "Not signed in" };
  const [status, ...accounts] = state.split(" / ");
  if (status !== "authenticated")
    return { signedOut: false, text: "This agent doesn’t report its sign-in" };
  return {
    signedOut: false,
    text:
      accounts.map((name) => name.replace(" (active)", "").replace(" - ", " · ")).join(", ") ||
      "Signed in",
  };
}

// Use the same colors in thread lists, the provider catalog and usage charts.
// Added accounts get a shade of their agent's color, so a chart can tell them apart.
export function providerColor(id: string, all: InstalledAgent[]) {
  const agent = agentOf(id);
  const color = agentColor(agent.replace(/^registry-/, ""));
  if (agent === id) return color;
  const position = all.filter((a) => agentOf(a.id) === agent).findIndex((a) => a.id === id);
  // Beyond three shades, spread hues by the golden angle and keep a tint of the agent color.
  if (position > 2) {
    const hue = ((position - 2) * 137.508) % 360;
    return `color-mix(in oklab, ${color} 25%, ${themeColor(hue, 27)})`;
  }
  const other = color === "var(--fg)" ? "var(--muted)" : "var(--fg)";
  return `color-mix(in oklab, ${color} ${position > 1 ? 30 : 60}%, ${other})`;
}

function agentColor(provider: string) {
  if (provider === "codex" || provider === "codex-acp") return "var(--fg)";
  if (provider === "claude" || provider === "claude-acp" || provider === "claude-agent-acp")
    return "var(--orange)";
  let hue = 0;
  for (const letter of provider) hue = (hue * 31 + letter.charCodeAt(0)) % 360;
  return themeColor(hue);
}

function themeColor(hue: number, lightness = 38) {
  return `light-dark(hsl(${hue} 65% ${lightness}%), hsl(${hue} 75% 70%))`;
}

export function availableUpdate(agent: InstalledAgent, releases: RegistryEntry[]) {
  return releases.find(
    (release) =>
      ("registry-" + release.id === agent.id ||
        (agent.installId && providerIdForRelease(release.id) === agent.id)) &&
      release.source &&
      newerRelease(agent.version, release.version),
  );
}

export async function checkAgentUpdates(
  host: Host,
  reason: "startup" | "browse" | "refresh" = "startup",
) {
  const api = host.platform.agents;
  const { all, checking } = host.agents.getState();
  const registry = all.filter((a) => a.installId || a.id.startsWith("registry-"));
  if (api.canInstall === false || checking || (reason === "startup" && !registry.length)) return;
  host.agents.setState({ checking: true, checkError: undefined });
  try {
    const releases = await api.catalog();
    host.agents.setState({ releases, lastCheck: Date.now() });
    if (reason === "browse") return;
    host.agents.setState({ updating: true });
    const failed = [];
    for (const agent of registry) {
      const update = availableUpdate(agent, releases);
      if (!agent.enabled || agent.inUse || !update || !agent.revision || !agent.installId) continue;
      try {
        if (
          stableVersion(agent.version) &&
          stableVersion(update.version) &&
          (await api.automatic?.(agent.installId))
        ) {
          // Both the grant and the server revision are checked again at installation.
          const result = await api.install(
            update.id,
            update.version,
            agent.revision,
            agent.installId,
          );
          if (result !== "cancelled") setInstalled(host, result);
        }
      } catch (e) {
        failed.push(agent.name + " – " + String(e));
      }
    }
    host.agents.setState({ checkError: failed.join(" ") || undefined });
    return releases;
  } catch (e) {
    host.agents.setState({ checkError: "Could not check the ACP Registry. " + String(e) });
  } finally {
    host.agents.setState({ checking: false, updating: false });
  }
}

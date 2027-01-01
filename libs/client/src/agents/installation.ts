import type { Platform } from "../platform/platform";
import type { Native } from "../platform/view";
import type { InstalledAgent } from "../platform/session";
import {
  detectedAction,
  providerIdForRelease,
  registryInstallation,
} from "../platform/agentRegistry";
import type { Host } from "../host/host";

const installHint =
  "To install an agent, open Settings → Providers & accounts in the Tuki desktop app.";

export function agentCommands(
  host: Host,
  request: Platform["remote"]["request"],
  native?: Native,
): Platform["agents"] {
  async function installAgent(
    selection: Parameters<Native["install"]>[0],
    revision?: string,
  ): Promise<InstalledAgent[] | "cancelled"> {
    if (!native) throw new Error(installHint);
    if (host.agents.getState().installing)
      throw new Error("Finish installing the other provider first.");
    const id = selection.source === "detected" ? selection.id : selection.provider;
    const report = (progress: import("../platform/view").InstallProgress) =>
      host.agents.setState({ installing: { id, progress } });
    report({ stage: "Preparing" });
    try {
      const entry = await native.install(selection, report);
      if (!entry) return "cancelled";
      report({ stage: "Finishing" });
      const saved = await request({
        type: "saveAgent",
        id: entry.id,
        agent: entry.agent,
        revision: revision ?? null,
      });
      const current = saved.find((item) => item.id === id);
      if (
        !current ||
        current.version !==
          (selection.source === "registry" ? selection.version : entry.agent.version) ||
        (current.installId ?? undefined) !== entry.agent.installId
      )
        throw new Error("Could not confirm the installed agent.");
      return saved;
    } finally {
      host.agents.setState({ installing: undefined });
    }
  }
  return {
    canInstall: !!native,
    list: () => request({ type: "agents" }),
    detect: native?.detect,
    useDetected: native?.detect
      ? async (agent) => {
          const installed = await request({ type: "agents" });
          if (
            host.agents.getState().builtinProviders?.includes(agent.id) ||
            !detectedAction(installed, agent.id, host.chats.getState().threads)
          )
            throw new Error("This provider is already configured.");
          return installAgent({ ...agent, source: "detected" });
        }
      : undefined,
    catalog: native?.catalog ?? (async () => []),
    automatic: native?.automatic,
    enable: (id, enabled, revision) => request({ type: "enable", id, enabled, revision }),
    uninstall: (id, revision) => request({ type: "uninstallAgent", id, revision }),
    clean: () => request({ type: "cleanAgentFiles" }),
    async install(id, version, revision, previous) {
      if (!native) throw new Error(installHint);
      // Check before running install scripts. Rust rechecks after the download.
      const installed = await request({ type: "agents" });
      const current = registryInstallation(installed, id, revision);
      if (
        current?.revision !== revision ||
        (current && !current.installId && !current.id.startsWith("registry-")) ||
        (previous !== undefined && (!current?.enabled || current.installId !== previous))
      )
        throw new Error("This installation changed. Review the current version and try again.");
      if (current?.inUse) throw new Error("Disconnect this agent's live conversations first.");
      return installAgent(
        {
          source: "registry",
          id,
          version,
          provider: current?.id ?? providerIdForRelease(id),
          installId: current?.installId,
          automatic: previous !== undefined,
        },
        revision,
      );
    },
    account: (input, operation) => request({ type: "account", input, operation }),
  };
}

import { localHost } from "../src/host/host";
import { setInstalled } from "../src/agents/agents";

export const workProvider = "codex~00000001";
export function setThreadAccounts(workName = "Work") {
  setInstalled(
    localHost,
    ["Personal", workName].map((name, index) => ({
      id: index ? workProvider : "codex",
      name: "Codex · " + name,
      version: "Configured",
      enabled: true,
      account: { agent: "codex", agentName: "Codex", name, revision: String(index) },
    })),
  );
}

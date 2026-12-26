import { AgentIcon } from "./AgentIcon";
import { threadAccount, useAgents } from "./agents";

export function ThreadAccount({ provider }: { provider: string }) {
  const account = useAgents((state) => threadAccount(state.all, provider));
  if (!account) return null;
  return (
    <span
      className="thread-account"
      role="group"
      aria-label="Thread account"
      title={account.agentName + " · " + account.name}
    >
      <AgentIcon provider={provider} />
      <bdi>{account.name}</bdi>
    </span>
  );
}

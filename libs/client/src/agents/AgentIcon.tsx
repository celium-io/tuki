import { useProviderColor } from "./agents";
import { registryIconId } from "../platform/agentRegistry";

// Keep provider choices local. Only use reviewed images bundled with this client.
const icons = import.meta.glob<string>("./registryIcons/*.svg", {
  eager: true,
  import: "default",
  query: "?inline",
});

export function AgentIcon({ provider }: { provider?: string }) {
  const providerColor = useProviderColor();
  const id = provider && registryIconId(provider);
  const icon = id && icons[`./registryIcons/${id}.svg`];
  return (
    <svg
      className="agent-icon"
      viewBox="0 0 16 16"
      aria-hidden="true"
      style={{
        color: provider ? providerColor(provider) : undefined,
        mask: icon ? `url("${icon}") center / contain no-repeat` : undefined,
      }}
    >
      {icon ? (
        <rect width="16" height="16" fill="currentColor" />
      ) : (
        <circle cx="8" cy="8" r="5" fill="currentColor" />
      )}
    </svg>
  );
}

import { useProviderColor } from "./agents";

export function AgentIcon({ provider }: { provider?: string }) {
  const providerColor = useProviderColor();
  return (
    <svg
      className="agent-icon"
      viewBox="0 0 16 16"
      aria-hidden="true"
      style={{ color: provider ? providerColor(provider) : undefined }}
    >
      <circle cx="8" cy="8" r="5" fill="currentColor" />
    </svg>
  );
}

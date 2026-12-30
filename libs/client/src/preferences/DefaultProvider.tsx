import { usePreferences } from "./store";
import { useAgents, useProviderName } from "../agents/agents";
import { primaryRoot, useChats } from "../chat/state";

export function DefaultProvider({ scope = "" }: { scope?: string }) {
  const { provider, overrides, update, setProjectProvider } = usePreferences();
  const providerName = useProviderName();
  const folders = useChats((s) => s.projectFolders);
  const selected = scope ? overrides[scope] : provider;
  const fallback = primaryRoot(folders, scope);
  const agents = useAgents((state) => state.all);
  const enabled = agents.filter((a) => a.enabled);
  const only =
    enabled.length === 1 && selected && enabled[0]?.id !== selected ? enabled[0] : undefined;
  function changeProvider(value: string) {
    if (value && !agents.some((a) => a.id === value && a.enabled)) return;
    if (scope) setProjectProvider(scope, value || null);
    else if (value) update({ provider: value });
  }

  return (
    <div className="prefs-field" data-setting="provider">
      <label htmlFor="default-provider">
        Default provider
        <small>
          {only
            ? "New threads use " + only.name + " while it is the only enabled agent."
            : scope
              ? "Applies to new threads here. Existing threads keep their agent."
              : "Server default for new threads. Projects can override it."}
        </small>
      </label>
      <select
        id="default-provider"
        disabled={!agents.length}
        value={agents.length ? (selected ?? "") : ""}
        onChange={(event) => changeProvider(event.target.value)}
      >
        {!agents.length && <option value="">No agents enabled</option>}
        {!!agents.length && scope && (
          <option value="">
            Inherit {providerName((scope !== fallback && overrides[fallback]) || provider)}
          </option>
        )}
        {!!agents.length && selected && !agents.some((a) => a.id === selected) && (
          <option value={selected} disabled>
            {providerName(selected)} (unavailable)
          </option>
        )}
        {agents
          .filter((a) => a.enabled || a.id === selected)
          .map((a) => (
            <option key={a.id} value={a.id} disabled={!a.enabled}>
              {a.name}
              {!a.enabled && " (disabled)"}
            </option>
          ))}
      </select>
    </div>
  );
}

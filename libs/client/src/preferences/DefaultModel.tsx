import { useState } from "react";
import { usePreferences } from "./store";
import { useAgents, useProviderName } from "../agents/agents";
import { primaryRoot, useChats } from "../chat/state";
import { previewFor, useModelPreviews } from "../chat/modelPreviews";
import { aliasTarget, displayName } from "../chat/modelChoices";
import { folderLabel } from "./ProjectSettings";

function modelValue(provider: string, model?: string) {
  return model ? JSON.stringify([provider, model]) : provider;
}

export function DefaultModel() {
  const {
    provider,
    overrides,
    defaultModel,
    modelOverrides,
    projectTitles,
    update,
    setProjectProvider,
  } = usePreferences();
  const providerName = useProviderName();
  const folders = useChats((s) => s.projectFolders);
  const projects = folders?.filter((folder) => folder.id !== null) ?? [];
  const [root, setRoot] = useState("");
  const scope = projects.some((folder) => folder.root === root) ? root : "";
  const parent = primaryRoot(folders, scope);
  const inherited = parent !== scope && overrides[parent];
  const selected = scope ? overrides[scope] : provider;
  const model = scope ? modelOverrides[scope] : defaultModel;
  const value = selected ? modelValue(selected, model) : "";
  const agents = useAgents((state) => state.all);
  const previews = useModelPreviews((state) => state.data?.providers);
  const live = useChats((s) => s.threads[s.selected]?.provider);
  const options = useChats((s) => s.chats[s.selected]?.options);
  const groups = agents
    .filter((a) => a.enabled)
    .map((agent) => {
      const current = agent.id === live && options?.find((o) => o.id === "model");
      const choices =
        (current || previewFor(previews, agent).find((o) => o.id === "model"))?.choices ?? [];
      const models = choices
        .filter((c) => !aliasTarget(choices, c))
        .map((c) => ({
          value: modelValue(agent.id, c.id),
          model: c.id,
          label: displayName(c) + " · " + agent.name,
        }));
      return { agent, models };
    });
  function label(id: string, model?: string) {
    if (!model) return providerName(id) + " · Agent default";
    return (
      groups.find((g) => g.agent.id === id)?.models.find((m) => m.model === model)?.label ??
      model + " · " + providerName(id)
    );
  }
  function choose(value: string) {
    if (!value && scope) return setProjectProvider(scope, null);
    for (const { agent, models } of groups) {
      const choice = models.find((m) => m.value === value);
      if (!choice && value !== agent.id) continue;
      if (scope) setProjectProvider(scope, agent.id, choice?.model);
      else update({ provider: agent.id, defaultModel: choice?.model });
      return;
    }
  }
  const active = groups.find((g) => g.agent.id === selected);
  return (
    <section className="prefs-section" data-setting="model">
      <h2>New threads</h2>
      {projects.length > 0 && (
        <div className="prefs-field">
          <label htmlFor="model-scope">Apply to</label>
          <select id="model-scope" value={scope} onChange={(e) => setRoot(e.target.value)}>
            <option value="">All projects</option>
            {projects.map((f) => (
              <option key={f.root} value={f.root}>
                {f.primary ? (projectTitles[f.root] ?? f.name) + " — " : ""}
                {folderLabel(f.root)}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="prefs-field">
        <label htmlFor="default-model">Default model</label>
        <select
          id="default-model"
          disabled={!groups.length && !scope}
          value={agents.length ? value : ""}
          onChange={(e) => choose(e.target.value)}
        >
          {!agents.length && !scope && <option value="">No agents enabled</option>}
          {scope && (
            <option value="">
              Inherit{" "}
              {inherited ? label(inherited, modelOverrides[parent]) : label(provider, defaultModel)}
            </option>
          )}
          {!!agents.length &&
            selected &&
            (!active || (model && !active.models.some((m) => m.model === model))) && (
              <option value={value} disabled>
                {label(selected, model)}
                {!active ? " (unavailable)" : " (saved)"}
              </option>
            )}
          {groups.map(({ agent, models }) => (
            <optgroup key={agent.id} label={agent.name}>
              <option value={agent.id}>{label(agent.id)}</option>
              {models.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
    </section>
  );
}

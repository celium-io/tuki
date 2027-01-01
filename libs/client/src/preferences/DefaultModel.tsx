import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { usePreferences } from "./store";
import { useAgents, useProviderName } from "../agents/agents";
import { primaryRoot, useChats } from "../chat/state";
import { previewFor, useModelPreviews } from "../chat/modelPreviews";
import { AgentIcon } from "../agents/AgentIcon";
import { ModelMenu, ModelMenuContent } from "../chat/ModelMenu";
import { ThreadOptions } from "./ThreadOptions";
import { modelName } from "../chat/modelChoices";
import { folderLabel } from "./ProjectSettings";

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
  const [open, setOpen] = useState(false);
  const agents = useAgents((state) => state.all);
  const previews = useModelPreviews((state) => state.data?.providers);
  const live = useChats((s) => s.threads[s.selected]?.provider);
  const options = useChats((s) => s.chats[s.selected]?.options);
  const providers = agents.filter((a) => a.enabled);
  const workspace = useChats((s) => s.threads[s.selected]?.workspace);
  const folder = folders?.find((f) => f.root === (scope || workspace));
  const liveModel = options?.find((o) => o.id === "model");
  const fallback = inherited || provider;
  const fallbackModel = inherited ? modelOverrides[parent] : defaultModel;
  const agent = selected || fallback;
  const current = providers.find((a) => a.id === agent);
  function label(id: string, model?: string) {
    const name = providerName(id);
    if (!model) return name + " · Agent default";
    const option =
      (live === id && liveModel) ||
      previewFor(
        previews,
        providers.find((a) => a.id === id),
      ).find((o) => o.id === "model");
    return modelName(option, model) + " · " + name;
  }
  const inheritedLabel = label(fallback, fallbackModel);
  const title =
    !agents.length && !scope
      ? "No agents enabled"
      : (selected ? label(selected, model) : "Inherit " + inheritedLabel) +
        (!current ? " (unavailable)" : "");
  function choose(id: string, model?: string) {
    if (scope) setProjectProvider(scope, id, model);
    else update({ provider: id, defaultModel: model });
    setOpen(false);
  }
  return (
    <section className="prefs-section" data-setting="model">
      <h2>New threads</h2>
      {projects.length > 0 && (
        <div className="prefs-field">
          <label htmlFor="model-scope">Apply to</label>
          <select id="model-scope" value={scope} onChange={(e) => setRoot(e.target.value)}>
            <option value="">Server default</option>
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
        <div>
          <label htmlFor="default-model">Default model</label>
          <small id="default-model-source">
            {!scope
              ? "Server default"
              : selected
                ? scope === parent
                  ? "This project"
                  : "This folder"
                : inherited
                  ? "Inherited from project"
                  : "Inherited from server"}
          </small>
        </div>
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger
            className="text-action provider"
            id="default-model"
            aria-describedby="default-model-source"
            title={title}
            disabled={!providers.length && !scope}
          >
            {current && <AgentIcon provider={agent} />}
            <span className="model-label">{title}</span>
            <ChevronDown className="model-chevron" aria-hidden />
          </Popover.Trigger>
          <ModelMenuContent side="bottom" aria-label="Default model">
            <ModelMenu
              providers={providers}
              provider={selected}
              selectedId={model}
              project={folder?.kind === "scratch" ? null : (folder?.id ?? workspace ?? null)}
              previews={previews}
              model={liveModel}
              liveProvider={liveModel ? live : undefined}
              onSelect={({ agent, choice }) => choose(agent.id, choice.id)}
              onProvider={choose}
              onClose={() => setOpen(false)}
              inherit={
                scope
                  ? {
                      label: inheritedLabel,
                      onSelect: () => {
                        setProjectProvider(scope, null);
                        setOpen(false);
                      },
                    }
                  : undefined
              }
            />
          </ModelMenuContent>
        </Popover.Root>
      </div>
      <ThreadOptions
        key={scope}
        scope={scope}
        parent={parent}
        agent={agent}
        options={live === agent && options?.length ? options : previewFor(previews, current)}
      />
    </section>
  );
}

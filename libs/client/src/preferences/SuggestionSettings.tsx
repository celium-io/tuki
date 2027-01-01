import { SettingHelp } from "./SettingHelp";
import { useState } from "react";
import type { PromptSuggestions } from "@tuki/protocol";
import { localAgent } from "../platform/agentRegistry";
import { useAgents, useProviderName } from "../agents/agents";
import { aliasTarget, displayName, modelRank, smallModel } from "../chat/modelChoices";
import { useModelPreviews } from "../chat/modelPreviews";
import { useChats } from "../chat/state";
import { usePreferences } from "./store";

function optionValue(choice: PromptSuggestions) {
  return choice.mode === "model"
    ? JSON.stringify([choice.mode, choice.provider, choice.model])
    : choice.mode;
}

function useSuggestionModels() {
  const agents = useAgents((state) => state.all);
  const previews = useModelPreviews((state) => state.data?.providers);
  const provider = useChats((state) => state.threads[state.selected]?.provider);
  const options = useChats((state) => state.chats[state.selected]?.options);
  return agents
    .filter((agent) => agent.enabled && localAgent(agent.id) !== undefined)
    .map((agent) => {
      // A connected agent reports its own list and gets no separate preview.
      const live = agent.id === provider ? options : undefined;
      const source = live?.some((o) => o.id === "model") ? live : previews?.[agent.id]?.options;
      const choices = source?.find((o) => o.id === "model")?.choices ?? [];
      const models = choices
        .filter((choice) => !aliasTarget(choices, choice))
        .map((choice) => {
          const small = smallModel(choice);
          const name = displayName(choice);
          const value: PromptSuggestions = {
            mode: "model",
            provider: agent.id,
            model: choice.id,
          };
          return { value, name, small, rank: modelRank(name) };
        })
        .sort(
          (a, b) =>
            Number(b.small) - Number(a.small) ||
            b.rank.major - a.rank.major ||
            b.rank.minor - a.rank.minor,
        );
      return { agent, models };
    });
}

export function SuggestionSettings() {
  const groups = useSuggestionModels();
  return (
    <>
      <SuggestionChoice groups={groups} setting="promptSuggestions" />
      <SuggestionChoice groups={groups} setting="gitSuggestions" />
    </>
  );
}

function SuggestionChoice({
  groups,
  setting,
}: {
  groups: ReturnType<typeof useSuggestionModels>;
  setting: "promptSuggestions" | "gitSuggestions";
}) {
  const git = setting === "gitSuggestions";
  const providerName = useProviderName();
  const choice = usePreferences((state) => state[setting]);
  const update = usePreferences((state) => state.update);
  const failed = useChats((state) => !!state.chats[state.selected]?.suggestionFailed);
  const [error, setError] = useState("");
  const choices: PromptSuggestions[] = [
    { mode: "off" },
    { mode: "agent" },
    ...groups.flatMap(({ models }) => models.map((model) => model.value)),
  ];
  const selected = optionValue(choice);
  const listed = choices.some((item) => optionValue(item) === selected);
  function change(value: string) {
    const next = choices.find((item) => optionValue(item) === value);
    if (!next) return;
    setError("");
    update({ [setting]: next }, (failure) => setError(failure.message));
  }
  return (
    <div className="prefs-field" data-setting={git ? "gitSuggestions" : "suggest"}>
      <span>
        <label htmlFor={setting}>
          {git ? "Suggest commit and pull request text" : "Suggest next prompt"}
        </label>
        <SettingHelp
          label={git ? "Git suggestions" : "prompt suggestions"}
          text={
            git
              ? "Review staged changes and project guidance before sending them to a separate session with tools off."
              : "Press Tab in an empty message box to accept. A selected model receives your last three messages and the end of the reply, using your plan or API key."
          }
        />
        {!git && failed && choice.mode === "model" && (
          <small role="status">
            The last suggestion failed. Check that {providerName(choice.provider)} is signed in and
            up to date, or pick another model.
          </small>
        )}
        {error && <small role="alert">{error}</small>}
      </span>
      <select id={setting} value={selected} onChange={(event) => change(event.target.value)}>
        <option value="off">Off</option>
        <option value="agent">{git ? "Thread agent and model" : "Agent’s own"}</option>
        {!listed && choice.mode === "model" && (
          <option value={selected}>
            {choice.model} · {providerName(choice.provider)} (not listed)
          </option>
        )}
        {groups.map(({ agent, models }) => (
          <optgroup key={agent.id} label={agent.name}>
            {models.map(({ value, name, small }) => (
              <option key={optionValue(value)} value={optionValue(value)}>
                {name}
                {small && " (recommended)"}
              </option>
            ))}
            {!models.length && <option disabled>Open a thread to load models</option>}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

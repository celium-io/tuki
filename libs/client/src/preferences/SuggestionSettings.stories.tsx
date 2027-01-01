import "./preferences.css";
import { expect, fn, waitFor, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { SuggestionSettings } from "./SuggestionSettings";
import { usePreferences } from "./store";
import { setInstalled, useAgents } from "../agents/agents";
import { useModelPreviews } from "../chat/modelPreviews";
import { useChats } from "../chat/state";
import { schema } from "../platform/preferences";
import { localCapabilities } from "../platform/platform";
import { localHost } from "../host/host";

const meta = preview.meta({
  title: "Preferences/Suggestions",
  component: SuggestionSettings,
  render: () => (
    <div className="prefs" style={{ display: "block" }}>
      <div className="prefs-body">
        <section className="prefs-section">
          <SuggestionSettings />
        </section>
      </div>
    </div>
  ),
  beforeEach() {
    const preferences = usePreferences.getState();
    usePreferences.setState(schema.parse({}));
    return () => usePreferences.setState(preferences, true);
  },
});

function suggestionModels(request = fn(async () => {})) {
  const platform = window.tuki;
  const agents = useAgents.getState();
  const previews = useModelPreviews.getState();
  const chats = useChats.getState();
  const model = (names: string[]) => [
    {
      id: "model",
      name: "Model",
      boolean: false,
      value: names[0] ?? "",
      choices: names.map((name) => ({ id: name.toLowerCase(), name })),
    },
  ];
  Object.assign(window, { tuki: { capabilities: localCapabilities, remote: { request } } });
  setInstalled(
    localHost,
    [{ id: "registry-example", name: "Example agent", version: "1", enabled: true }],
    ["claude", "codex"],
  );
  useModelPreviews.setState({
    data: {
      workspace: "D:/projects/trails",
      providers: {
        claude: { revision: null, options: model(["Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]) },
        "registry-example": { revision: null, options: model(["Example mini"]) },
      },
    },
  });
  return () => {
    Object.assign(window, { tuki: platform });
    useAgents.setState(agents, true);
    useModelPreviews.setState(previews, true);
    useChats.setState(chats, true);
  };
}

export const ModelChoices = meta.story({
  beforeEach: () => suggestionModels(),
  play: async ({ canvas, userEvent }) => {
    const setting = canvas.getByLabelText(/^Suggest next prompt/);
    const git = canvas.getByLabelText(/^Suggest commit and pull request text/);
    await expect(git).toHaveDisplayValue("Thread agent and model");
    await expect(setting).toHaveDisplayValue("Agent’s own");
    await expect(
      canvas.getByRole("button", { name: "About prompt suggestions" }),
    ).toHaveAccessibleDescription(/receives your last three messages and the end of the reply/);
    const options = Array.from(setting.querySelectorAll("option"), (o) => o.textContent);
    await expect(options).toEqual([
      "Off",
      "Agent’s own",
      "Haiku 5.5 (recommended)",
      "Opus 5.5",
      "Sonnet 5.5",
      "Open a thread to load models",
    ]);
    await expect(
      within(setting).getByRole("option", { name: "Open a thread to load models" }),
    ).toBeDisabled();
    await userEvent.selectOptions(setting, "Haiku 5.5 (recommended)");
    const promptSuggestions = { mode: "model", provider: "claude", model: "haiku 5.5" } as const;
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "preferences",
      changes: { promptSuggestions },
    });
    usePreferences.setState({ promptSuggestions });
    await waitFor(() => expect(setting).toHaveDisplayValue("Haiku 5.5 (recommended)"));
    await userEvent.selectOptions(git, "Sonnet 5.5");
    const gitSuggestions = { mode: "model", provider: "claude", model: "sonnet 5.5" } as const;
    await expect(window.tuki.remote.request).toHaveBeenLastCalledWith({
      type: "preferences",
      changes: { gitSuggestions },
    });
    usePreferences.setState({ gitSuggestions });
    await waitFor(() => expect(git).toHaveDisplayValue("Sonnet 5.5"));
    await expect(setting).toHaveDisplayValue("Haiku 5.5 (recommended)");
  },
});

export const Failed = meta.story({
  beforeEach() {
    const restore = suggestionModels(
      fn(async () => {
        throw new Error("Choose an enabled agent.");
      }),
    );
    usePreferences.setState({
      promptSuggestions: { mode: "model", provider: "codex", model: "retired-model" },
    });
    useChats.setState({
      selected: "trail",
      chats: {
        trail: {
          status: "ready",
          entries: [],
          permissions: [],
          options: [],
          commands: [],
          queue: [],
          images: [],
          paused: false,
          browserAccess: false,
          suggestionFailed: true,
        },
      },
    });
    return restore;
  },
  play: async ({ canvas, userEvent }) => {
    const setting = canvas.getByLabelText(/^Suggest next prompt/);
    await expect(setting).toHaveDisplayValue("retired-model · Codex (not listed)");
    await expect(canvas.getByText(/Check that Codex is signed in/)).toBeVisible();
    await userEvent.selectOptions(setting, "Off");
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Choose an enabled agent.");
    await expect(setting).toHaveDisplayValue("retired-model · Codex (not listed)");
  },
});

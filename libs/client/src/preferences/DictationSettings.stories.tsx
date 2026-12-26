import "./preferences.css";
import { expect, fn, waitFor, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { DictationSettings } from "./DictationSettings";
import { useDictation } from "../chat/dictation";
import { useButtonTooltips } from "../app/useButtonTooltips";
import type { SpeechAction, SpeechSettings } from "../platform/platform";

const state: SpeechSettings = {
  selected: "windows",
  language: "auto",
  models: [
    { id: "parakeet", name: "Parakeet Unified English 0.6B", size: 501350460, installed: false },
    { id: "base", name: "Whisper Base", size: 147951465, installed: false },
    { id: "small", name: "Whisper Small", size: 487601967, installed: false },
    {
      id: "large-v3-turbo-q5_0",
      name: "Whisper Large v3 Turbo · Q5",
      size: 583209623,
      installed: false,
    },
  ],
};
const settings = fn<(action?: SpeechAction) => Promise<SpeechSettings>>();

function holdDownload(stage: "download" | "install" = "download") {
  let download: SpeechSettings["download"];
  let finish: (value: SpeechSettings) => void;
  let fail: () => void;
  const pending = new Promise<SpeechSettings>((resolve, reject) => {
    finish = resolve;
    fail = () => reject(new Error("Download interrupted"));
  });
  settings.mockImplementation(async (action) => {
    if (action?.type === "install") {
      download =
        stage === "install"
          ? { id: action.id, percent: 100, installing: true }
          : { id: action.id, percent: 42 };
      return pending;
    }
    if (action?.type === "cancel") {
      download = undefined;
      finish(state);
    }
    return { ...state, download };
  });
  return () => {
    download = undefined;
    fail();
  };
}

function Page() {
  useButtonTooltips();
  return (
    <div className="prefs" style={{ display: "block" }}>
      <div className="prefs-body">
        <DictationSettings />
      </div>
    </div>
  );
}

const meta = preview.meta({
  title: "Preferences/Dictation",
  component: DictationSettings,
  render: () => <Page />,
  beforeEach() {
    const previous = window.tuki;
    const current = structuredClone(state);
    settings.mockReset().mockImplementation(async (action?: SpeechAction) => {
      if (action?.type === "install") {
        current.models.find((m) => m.id === action.id)!.installed = true;
        current.selected = action.id;
      }
      if (action?.type === "select") current.selected = action.id;
      if (action?.type === "language") current.language = action.language;
      if (action?.type === "remove")
        current.models.find((m) => m.id === action.id)!.installed = false;
      return structuredClone(current);
    });
    Object.assign(window, {
      tuki: { dictation: { local: true, settings, start: fn(), cancel: fn() } },
    });
    return () => Object.assign(window, { tuki: previous });
  },
});

export const NeedsSetup = meta.story({
  beforeEach() {
    settings.mockResolvedValueOnce({ ...state, needsSetup: true });
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("radio", { name: "System" })).toBeEnabled();
    for (const choice of canvas.getAllByRole("radio")) await expect(choice).not.toBeChecked();
    await expect(canvas.getAllByRole("radio")).toHaveLength(3);
    await expect(canvas.getByRole("radio", { name: "Multilingual" })).toBeDisabled();
    await expect(canvas.getByText(/Hebrew.*557 MiB/)).toBeVisible();
    await expect(canvas.getByLabelText("When the speech model loads")).toHaveAttribute(
      "data-tooltip",
      expect.stringMatching(/loads when you press the microphone and stays ready for 5 minutes/),
    );
    await expect(canvas.getByLabelText("Install English only")).toBeEnabled();
    await expect(canvas.getByLabelText("Install Multilingual")).toBeEnabled();
    await expect(canvas.queryByLabelText("Spoken language")).toBeNull();
  },
});

export const SpeechText = meta.story({
  play: async ({ canvas, userEvent }) => {
    const words = await canvas.findByLabelText(/^Your words/);
    await userEvent.type(words, "Zustand{Enter}Noa");
    await expect(useDictation.getState().words).toBe("Zustand\nNoa");
    const tidy = canvas.getByRole("switch", { name: "Tidy up speech" });
    await expect(tidy).toBeChecked();
    await userEvent.click(tidy);
    await expect(tidy).not.toBeChecked();
    // Both belong to this device and survive a restart.
    await expect(localStorage.getItem("tuki.dictation.words")).toBe("Zustand\nNoa");
    await expect(localStorage.getItem("tuki.dictation.tidy")).toBe("off");
  },
});

export const ModelLoading = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByLabelText("Install English only"));
    await expect(await canvas.findByRole("radio", { name: "English only" })).toBeChecked();
    await userEvent.hover(canvas.getByLabelText("When the speech model loads"));
    const tooltip = await within(document.body).findByRole("tooltip");
    await expect(tooltip).toHaveTextContent("The model loads when you press the microphone");
    await expect(tooltip).toHaveTextContent("about 900 MB of memory");
    await expect(tooltip).toHaveTextContent("unloads after 5 minutes without dictation");
  },
});

export const SwitchedOff = meta.story({
  play: async ({ canvas, userEvent }) => {
    const toggle = await canvas.findByRole("switch", { name: "Dictation on this device" });
    await expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await expect(toggle).not.toBeChecked();
    await expect(settings).toHaveBeenCalledWith({ type: "unload" });
    await expect(localStorage.getItem("tuki.dictation")).toBe("off");
    await expect(await canvas.findByRole("radio", { name: "System" })).toBeEnabled();
  },
});

export const Installing = meta.story({
  play: async ({ canvas, userEvent }) => {
    holdDownload("install");
    await userEvent.click(await canvas.findByLabelText("Install English only"));
    await expect(settings).toHaveBeenCalledWith({ type: "install", id: "parakeet" });
    const bar = await canvas.findByRole("progressbar", {
      name: "Installing English only",
    });
    await expect(bar).toBeVisible();
    await expect(bar).not.toHaveAttribute("value");
    await expect(canvas.getByRole("radio", { name: "System" })).toBeDisabled();
    await expect(canvas.getByLabelText("Install Multilingual")).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});

export const ParakeetReady = meta.story({
  beforeEach() {
    settings.mockResolvedValueOnce({ ...state, needsSetup: true });
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("radio", { name: "English only" })).toBeDisabled();
    await userEvent.click(canvas.getByLabelText("Install English only"));
    await expect(settings).toHaveBeenCalledWith({ type: "install", id: "parakeet" });
    await waitFor(() => expect(canvas.getByRole("radio", { name: "English only" })).toBeChecked());
    await expect(canvas.queryByLabelText("Remove English only")).toBeNull();
    await expect(canvas.queryByLabelText("Spoken language")).toBeNull();
  },
});

export const WhisperLoading = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByLabelText("Install Multilingual"));
    const language = await canvas.findByLabelText("Spoken language");
    await expect(language).toHaveValue("auto");
    await expect(language).toHaveAccessibleDescription("Leave on automatic if you mix languages.");
    await userEvent.hover(canvas.getByLabelText("When the speech model loads"));
    const tooltip = await within(document.body).findByRole("tooltip");
    await expect(tooltip).toHaveTextContent("With a separate graphics card, the model stays ready");
    await expect(tooltip).toHaveTextContent("Without a graphics card, it loads for each recording");
  },
});

export const DownloadProgress = meta.story({
  play: async ({ canvas, userEvent }) => {
    holdDownload();
    await userEvent.click(await canvas.findByLabelText("Install Multilingual"));
    await expect(settings).toHaveBeenCalledWith({ type: "install", id: "large-v3-turbo-q5_0" });
    const bar = await canvas.findByRole("progressbar", { name: "Downloading Multilingual" });
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute("value", "42");
    await expect(canvas.getByRole("radio", { name: "System" })).toBeDisabled();
    await expect(canvas.getByLabelText("Install English only")).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});

export const DownloadCancelled = meta.story({
  play: async ({ canvas, userEvent }) => {
    holdDownload();
    await userEvent.click(await canvas.findByLabelText("Install Multilingual"));
    await expect(await canvas.findByRole("progressbar")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(settings).toHaveBeenCalledWith({ type: "cancel" });
    await expect(await canvas.findByLabelText("Install Multilingual")).toBeEnabled();
    await expect(canvas.queryByRole("progressbar")).toBeNull();
    await expect(canvas.getByRole("radio", { name: "System" })).toBeChecked();
    await expect(canvas.getByRole("radio", { name: "System" })).toBeEnabled();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
});

export const DownloadFailed = meta.story({
  play: async ({ canvas, userEvent }) => {
    const fail = holdDownload();
    await userEvent.click(await canvas.findByLabelText("Install Multilingual"));
    await expect(await canvas.findByRole("progressbar")).toBeVisible();
    fail();
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Could not update dictation");
    await waitFor(() => expect(canvas.getByLabelText("Install Multilingual")).toBeEnabled());
    await expect(canvas.queryByRole("progressbar")).toBeNull();
    await expect(canvas.getByRole("radio", { name: "System" })).toBeChecked();
  },
});

export const ReadFailed = meta.story({
  beforeEach() {
    settings.mockRejectedValue(new Error("Read failed"));
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not read dictation settings.",
    );
    await expect(canvas.queryByRole("radio")).toBeNull();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
});

export const UpdateFailed = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByLabelText("Install Multilingual"));
    const language = await canvas.findByLabelText("Spoken language");
    settings.mockRejectedValueOnce(new Error("Update failed"));
    await userEvent.selectOptions(language, "en");
    await expect(settings).toHaveBeenCalledWith({ type: "language", language: "en" });
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Could not update dictation");
    await expect(language).toHaveValue("auto");
    await expect(language).toBeEnabled();
    await expect(canvas.getByRole("radio", { name: "Multilingual" })).toBeChecked();
  },
});

export const MissingModel = meta.story({
  beforeEach() {
    settings.mockResolvedValue({ ...state, selected: "large-v3-turbo-q5_0" });
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("radio", { name: "Multilingual" })).toBeChecked();
    await expect(canvas.getByText(/\(missing\)/)).toBeVisible();
    await expect(canvas.getByLabelText("Install Multilingual")).toBeEnabled();
  },
});

export const EarlierModels = meta.story({
  beforeEach() {
    const models = state.models.map((m) => ({ ...m, installed: m.id === "small" }));
    settings.mockResolvedValue({ ...state, models });
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("radio", { name: "Whisper Small" })).toBeEnabled();
    await expect(canvas.queryByRole("radio", { name: "Whisper Base" })).toBeNull();
    await userEvent.click(canvas.getByLabelText("Remove Whisper Small"));
    await expect(settings).toHaveBeenCalledWith({ type: "remove", id: "small" });
  },
});

export const BrowserRecognition = meta.story({
  beforeEach() {
    window.tuki.dictation = { local: false, start: fn(), cancel: fn() };
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/Your browser may send audio/)).toBeVisible();
    await expect(canvas.getByRole("switch", { name: "Dictation on this device" })).toBeChecked();
    await expect(canvas.queryByRole("radio")).toBeNull();
    await expect(settings).not.toHaveBeenCalled();
  },
});

export const Unavailable = meta.story({
  beforeEach() {
    window.tuki.dictation = undefined;
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/Speech recognition is unavailable here/)).toBeVisible();
    await expect(canvas.queryByRole("radio")).toBeNull();
    await expect(settings).not.toHaveBeenCalled();
  },
});

export const LocalModels = meta.story({
  play: async ({ canvas, userEvent }) => {
    const choice = (name: string) => canvas.getByRole("radio", { name });
    await userEvent.click(await canvas.findByLabelText("Install Multilingual"));
    await waitFor(() => expect(choice("Multilingual")).toBeChecked());
    await userEvent.selectOptions(canvas.getByLabelText("Spoken language"), "he");
    await expect(canvas.getByLabelText("Spoken language")).toHaveValue("he");
    await userEvent.click(canvas.getByLabelText("Install English only"));
    await waitFor(() => expect(choice("English only")).toBeChecked());
    await expect(canvas.queryByLabelText("Spoken language")).toBeNull();
    await userEvent.click(canvas.getByText("System"));
    await expect(settings).toHaveBeenCalledWith({ type: "select", id: "windows" });
    await waitFor(() => expect(choice("System")).toBeChecked());
    await userEvent.click(canvas.getByLabelText("Remove English only"));
    await expect(await canvas.findByLabelText("Install English only")).toBeVisible();
    await expect(choice("English only")).toBeDisabled();
    await userEvent.click(choice("Multilingual"));
    await expect(await canvas.findByLabelText("Spoken language")).toHaveValue("he");
  },
});

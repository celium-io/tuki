import { expect, fn, spyOn, within, waitFor } from "storybook/test";
import { browser } from "../browser/client";
import preview from "../../.storybook/preview";
import { setInstalled, useAgents } from "../agents/agents";
import * as Popover from "@radix-ui/react-popover";
import { useRef } from "react";
import { ModelPicker } from "./ModelPicker";
import { ModelMenu, ModelMenuContent } from "./ModelMenu";
import { PromptInput, SendButton } from "./PromptInput";
import { scoreSource, useCodingScores } from "./codingScores";
import { useModelPreviews } from "./modelPreviews";
import { Composer } from "./Composer";
import { useChats, type Conversation } from "./store";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chat,
  noop,
  request,
  threadCommand,
  CurrentConversation,
  fastOption,
} from "../../.storybook/workspace";
import { localHost } from "../host/host";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const ModelPreview = meta.story({
  beforeEach() {
    const agents = useAgents.getState();
    const previous = useModelPreviews.getState();
    setInstalled(localHost, [], ["claude"]);
    useModelPreviews.setState({
      data: {
        workspace: "/example/hills",
        providers: {
          claude: {
            revision: null,
            options: [
              {
                id: "model",
                name: "Model",
                value: "light",
                boolean: false,
                choices: [
                  { id: "light", name: "Claude Haiku 8.1" },
                  { id: "older", name: "Claude Opus 6.2" },
                  { id: "new", name: "Claude Fable 7.1" },
                ],
              },
              {
                id: "effort",
                name: "Effort",
                value: "low",
                boolean: false,
                choices: [
                  { id: "low", name: "Low" },
                  { id: "high", name: "High" },
                ],
              },
              fastOption,
            ],
          },
        },
      },
    });
    return () => {
      useAgents.setState(agents, true);
      useModelPreviews.setState(previous, true);
    };
  },
  render: () => (
    <ModelPicker
      thread={{ ...thread, provider: "claude", workspace: "/example/hills", sessionId: undefined }}
      chat={{ ...chat, status: "idle", entries: [], options: [] }}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole("button", { name: "Select model, Claude Code" });
    await expect(trigger).toHaveTextContent(/^Select model$/);
    await userEvent.click(trigger);
    const menu = within(await within(document.body).findByRole("dialog", { name: "Select model" }));
    await expect(menu.getAllByRole("option").map((row) => row.textContent)).toEqual([
      "Fable 7.1",
      "Opus 6.2",
      "Haiku 8.1",
    ]);
    await expect(menu.getByRole("button", { name: "High" })).toBeDisabled();
    await expect(menu.getByRole("button", { name: "Fast" })).toBeDisabled();
    await expect(menu.queryByRole("combobox", { name: "Access" })).toBeNull();
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(menu.getByRole("option", { name: "Fable 7.1" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "selectModel",
        from: "claude",
        provider: "claude",
        model: "new",
        handoff: false,
      }),
    );
  },
});
// Both agents offer River 3.0. Only the exact models below have a score.
function scoredModels(scores: [string, number][]) {
  const agents = useAgents.getState();
  const previews = useModelPreviews.getState();
  setInstalled(localHost, [], ["claude", "codex"]);
  useCodingScores.setState({ scores: new Map(scores), updatedAt: Date.UTC(2026, 11, 20) });
  useModelPreviews.setState({
    data: {
      workspace: thread.workspace,
      providers: {
        claude: {
          revision: null,
          options: [
            {
              id: "model",
              name: "Model",
              value: "river",
              boolean: false,
              choices: [
                { id: "river", name: "River 3.0" },
                { id: "acme/river-3.0", name: "River 3.0" },
                { id: "pine", name: "Pine 4.0" },
              ],
            },
          ],
        },
      },
    },
  });
  return () => {
    useAgents.setState(agents, true);
    useModelPreviews.setState(previews, true);
  };
}
function ScoredPicker() {
  return (
    <ModelPicker
      thread={thread}
      chat={{
        ...chat,
        canHandoff: true,
        options: [
          {
            id: "model",
            name: "Model",
            boolean: false,
            value: "meadow",
            choices: [
              { id: "meadow", name: "Meadow 7.2" },
              { id: "fern", name: "Fern 2.1" },
              { id: "river", name: "River 3.0" },
              { id: "river-preview", name: "River 3.0 Preview" },
              { id: "lake", name: "Lake 5.0" },
            ],
          },
          {
            id: "effort",
            name: "Effort",
            boolean: false,
            value: "low",
            choices: [
              { id: "low", name: "Low" },
              { id: "high", name: "High" },
            ],
          },
        ],
      }}
      onAgents={noop}
    />
  );
}
async function openScores(
  canvas: ReturnType<typeof within>,
  userEvent: { click(element: Element): Promise<void> },
) {
  await userEvent.click(canvas.getByRole("button", { name: /^Select model, Codex/ }));
  const picker = within(await within(document.body).findByRole("dialog", { name: "Select model" }));
  const rows = () => picker.getAllByRole("option").map((row) => row.textContent);
  return { picker, rows, sort: picker.getByRole("button", { name: "Sort by coding score" }) };
}
const fictionalScores: [string, number][] = [
  ["meadow-7.2", 61],
  ["fern-2.1", 0],
  ["river-3.0", 88.5],
  ["pine-4.0", 72.4],
];
export const CodingScores = meta.story({
  beforeEach: () => scoredModels(fictionalScores),
  render: () => <ScoredPicker />,
  play: async ({ canvas, userEvent }) => {
    const { picker, rows, sort } = await openScores(canvas, userEvent);
    const original = [
      "Meadow 7.2",
      "River 3.0Claude Code · river",
      "River 3.0Claude Code · acme/river-3.0",
      "Pine 4.0Claude Code",
      "Fern 2.1",
      "River 3.0Codex",
      "River 3.0 Preview",
      "Lake 5.0",
    ];
    await expect(sort).toHaveAttribute("aria-pressed", "false");
    await expect(rows()).toEqual(original);
    await expect(picker.queryByText(/LiveBench/)).toBeNull();
    await userEvent.click(sort);
    const scored = [
      "Meadow 7.261",
      "River 3.0Claude Code · river88.5",
      "River 3.0Codex88.5",
      "Pine 4.0Claude Code72.4",
      "Fern 2.10",
      "River 3.0Claude Code · acme/river-3.0No score",
      "River 3.0 PreviewNo score",
      "Lake 5.0No score",
    ];
    await expect(rows()).toEqual(scored);
    await expect(request).not.toHaveBeenCalled();
    const source = picker.getByRole("link", { name: "LiveBench 2.0 Coding" });
    await expect(source).toHaveAttribute("href", scoreSource.home + "/");
    await expect(picker.getByText(/Dec 16, 2026 edition/)).toBeVisible();
    await expect(picker.getByRole("status")).toHaveTextContent("Scores from Dec 20, 2026.");
    await expect(picker.getByRole("button", { name: "High" })).toBeEnabled();

    // Enter must reach the button, not the list, which would choose the highlighted model.
    await userEvent.keyboard("{Enter}");
    await expect(request).not.toHaveBeenCalled();
    await expect(rows()).toEqual(original);
    await userEvent.keyboard("{Enter}");
    await expect(rows()).toEqual(scored);
    // The same name from another agent must keep its own agent and ID.
    await userEvent.click(picker.getByRole("option", { name: /River 3.0 Codex/ }));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({
        type: "selectModel",
        from: "codex",
        provider: "codex",
        model: "river",
        handoff: false,
      }),
    );
    await expect(rows()).toEqual(scored);
    await userEvent.type(picker.getByPlaceholderText("Search models"), "Pine");
    await expect(rows()).toEqual(["Pine 4.0Claude Code72.4"]);
    const open = spyOn(browser, "open").mockResolvedValue("scores");
    try {
      await userEvent.click(picker.getByRole("link", { name: "LiveBench 2.0 Coding" }));
      await expect(open).toHaveBeenCalledWith(scoreSource.home + "/");
    } finally {
      open.mockRestore();
    }
    await waitFor(() => expect(within(document.body).queryByRole("listbox")).toBeNull());
    const reopened = await openScores(canvas, userEvent);
    await expect(reopened.picker.getByPlaceholderText("Search models")).toHaveValue("");
    await expect(reopened.rows()).toEqual(scored);
    await userEvent.click(reopened.picker.getByRole("option", { name: /Lake 5.0/ }));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({
        type: "selectModel",
        from: "codex",
        provider: "codex",
        model: "lake",
        handoff: false,
      }),
    );
    await expect(reopened.rows()).toEqual(scored);
  },
});
export const NarrowCodingScores = meta.story({
  tags: ["phone"],
  beforeEach: () => scoredModels(fictionalScores),
  render: () => <ScoredPicker />,
  play: async ({ canvas, userEvent }) => {
    const { picker, rows, sort } = await openScores(canvas, userEvent);
    await userEvent.click(sort);
    await expect(rows()[1]).toBe("River 3.0Claude Code · river88.5");
    const menu = picker.getByRole("listbox").closest<HTMLElement>("[role=dialog]")!;
    await expect(menu.scrollWidth).toBeLessThanOrEqual(menu.clientWidth);
    await expect(picker.getByRole("link", { name: "LiveBench 2.0 Coding" })).toBeVisible();
    await expect(picker.getByRole("button", { name: "High" })).toBeVisible();
  },
});
export const MissingCodingScores = meta.story({
  beforeEach() {
    const restore = scoredModels([]);
    useCodingScores.setState({ stale: true });
    return restore;
  },
  render: () => <ScoredPicker />,
  play: async ({ canvas, userEvent }) => {
    const { picker, rows, sort } = await openScores(canvas, userEvent);
    const original = rows();
    await userEvent.click(sort);
    await expect(rows()).toEqual(original.map((row) => row + "No score"));
    await expect(picker.getByRole("status")).toHaveTextContent(
      "None of these models has a score. Couldn’t check for new scores. Showing those from Dec 20, 2026.",
    );
    for (const row of picker.getAllByRole("option"))
      await expect(row).not.toHaveAttribute("aria-disabled", "true");
  },
});
function PendingControls({ send }: { send: () => void }) {
  const agent = { id: "sample", name: "Sample" };
  const choice = { id: "fern", name: "Fern" };
  const returnToPrompt = useRef(false);
  return (
    <>
      <PromptInput
        id="draft"
        aria-label="Draft"
        phoneInput={false}
        sendKey="mod-enter"
        onSend={send}
      />
      <Popover.Root>
        <Popover.Trigger aria-label="Select model">Model</Popover.Trigger>
        <ModelMenuContent
          promptId="draft"
          returnToPrompt={returnToPrompt}
          aria-label="Select model"
        >
          <ModelMenu
            provider={agent.id}
            providers={[agent]}
            disabled
            onSelect={noop}
            rows={[{ agent, choice, name: choice.name, selected: false }]}
          />
        </ModelMenuContent>
      </Popover.Root>
      <SendButton queueing onClick={send} />
    </>
  );
}

export const PendingModel = meta.story({
  beforeEach() {
    useChats.setState({ chats: { demo: { ...chat, pendingModel: "fern" } } });
  },
  render: () => <CurrentConversation />,
  play: async ({ mount, userEvent }) => {
    const send = fn();
    const controls = await mount(<PendingControls send={send} />);
    await userEvent.click(controls.getByLabelText("Select model"));
    const menu = within(await within(document.body).findByRole("dialog"));
    await expect(menu.getByRole("option")).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(controls.getByLabelText("Draft")).toHaveFocus());
    await userEvent.keyboard("One{Enter}Two");
    await expect(controls.getByLabelText("Draft")).toHaveValue("One\nTwo");
    await expect(send).not.toHaveBeenCalled();
    await userEvent.click(controls.getByRole("button", { name: "Queue message" }));
    await expect(send).toHaveBeenCalledTimes(1);

    const canvas = await mount(<CurrentConversation />);
    await expect(canvas.getByRole("status")).toHaveTextContent("Applying Fern 2.1…");
    await userEvent.click(canvas.getByRole("button", { name: /^Select model,/ }));
    const picker = within(
      await within(document.body).findByRole("dialog", { name: "Select model" }),
    );
    await expect(canvas.queryByText("Applying Fern 2.1…")).toBeNull();
    const pending = picker.getByRole("option", { name: /Fern 2.1/ });
    await expect(pending).toHaveAttribute("aria-busy", "true");
    await expect(pending).toHaveTextContent("Applying…");
    await expect(pending).toHaveAttribute("aria-disabled", "true");
    const current = picker.getByRole("option", { name: "Meadow 7.2" });
    await expect(current).toHaveAttribute("aria-current", "true");
    await expect(current).toHaveAttribute("aria-disabled", "true");
    await expect(request).not.toHaveBeenCalled();
  },
});
export const ModelChangeFailed = meta.story({
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole("button", { name: /^Select model,/ });
    const popup = within(document.body);
    await userEvent.click(trigger);
    await userEvent.click(await popup.findByRole("option", { name: "Fern 2.1" }));
    const change = threadCommand({
      type: "selectModel",
      from: "codex",
      provider: "codex",
      model: "fern",
      handoff: false,
    });
    await expect(request).toHaveBeenCalledExactlyOnceWith(change);
    const modelError = "Could not switch to Fern 2.1. Try again.";
    useChats.setState({ chats: { demo: { ...chat, modelError } } });
    await expect(await popup.findByRole("alert")).toHaveTextContent(modelError);
    await expect(canvas.queryByRole("alert")).toBeNull();
    await userEvent.click(popup.getByRole("button", { name: "Done" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(modelError);
    await expect(trigger).toHaveTextContent("Meadow 7.2");
    await userEvent.click(trigger);
    await userEvent.click(await popup.findByRole("option", { name: "Fern 2.1" }));
    await expect(request).toHaveBeenCalledTimes(2);
    await expect(request).toHaveBeenLastCalledWith(change);
    await expect(popup.getByRole("alert")).toHaveTextContent(modelError);
  },
});
export const ModelSearch = meta.story({
  render: () => (
    <ModelPicker
      thread={thread}
      chat={{
        ...chat,
        options: [
          {
            id: "model",
            name: "Model",
            boolean: false,
            value: "default",
            choices: [
              { id: "default", name: "Default (Recommended)" },
              { id: "fern", name: "Fern 2.1" },
            ],
          },
        ],
      }}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole("button", { name: "Select model, Codex, Automatic" });
    await expect(trigger).toHaveTextContent(/^Automatic$/);
    await userEvent.click(trigger);
    const popup = within(
      await within(document.body).findByRole("dialog", { name: "Select model" }),
    );
    const automatic = popup.getByRole("option", { name: "Automatic Default" });
    await expect(automatic).toHaveAttribute("aria-current", "true");
    await expect(automatic).toHaveAttribute("title", "Codex / Automatic");
    await userEvent.type(popup.getByRole("combobox"), "missing");
    await expect(popup.getByText("No matching models")).toBeVisible();
    await expect(popup.queryByRole("button", { name: "Manage providers" })).toBeNull();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const DefaultModel = meta.story({
  beforeEach() {
    const previous = useAgents.getState();
    setInstalled(localHost, [], ["claude"]);
    return () => useAgents.setState(previous, true);
  },
  render: () => (
    <ModelPicker
      thread={{ ...thread, provider: "claude", workspace: "/example/valley" }}
      chat={{
        ...chat,
        options: [
          {
            id: "model",
            name: "Model",
            boolean: false,
            value: "default",
            choices: [
              { id: "default", name: "Default (Recommended)", resolvedModel: "speaker" },
              { id: "light", name: "Claude Haiku 6.1" },
              { id: "speaker", name: "Claude Sonnet 5.6" },
              { id: "older", name: "Claude Opus 5.9" },
              { id: "newer", name: "Claude Opus 5.10" },
            ],
          },
        ],
      }}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole("button", { name: "Select model, Claude Code, Sonnet 5.6" });
    await expect(trigger).toHaveTextContent(/^Sonnet 5\.6$/);
    await userEvent.click(trigger);
    const list = within(await within(document.body).findByRole("listbox"));
    const rows = list.getAllByRole("option");
    await expect(rows.map((row) => row.textContent)).toEqual([
      "Sonnet 5.6Default",
      "Opus 5.10",
      "Opus 5.9",
      "Haiku 6.1",
    ]);
    await expect(rows[0]).toHaveAttribute("aria-current", "true");
    await expect(list.queryByText(/Recommended/)).toBeNull();
    await userEvent.click(list.getByRole("option", { name: "Opus 5.10" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "selectModel",
        from: "claude",
        provider: "claude",
        model: "newer",
        handoff: false,
      }),
    );
    await expect(within(document.body).getByRole("button", { name: "Done" })).toBeVisible();
  },
});
export const NextMessageModel = meta.story({
  beforeEach() {
    useChats.setState({ chats: { demo: { ...chat, nextModel: { model: "fern" } } } });
  },
  render: function Pending() {
    const owner = useChats((state) => state.threads[thread.id] ?? thread);
    const current = useChats((state) => state.chats[thread.id] ?? chat);
    return (
      <ModelPicker
        thread={owner}
        chat={{
          ...current,
          status: "working",
          options: [
            ...current.options,
            {
              id: "effort",
              name: "Effort",
              boolean: false,
              value: "low",
              choices: [
                { id: "low", name: "Low" },
                { id: "high", name: "High" },
              ],
            },
          ],
        }}
        onAgents={noop}
      />
    );
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Select model, Codex, Next Fern 2.1" }),
    );
    const picker = within(
      await within(document.body).findByRole("dialog", { name: "Select model" }),
    );
    await expect(picker.queryByText("Next message")).toBeNull();
    await expect(picker.queryByText(/current turn stays unchanged/)).toBeNull();
    const resetButton = picker.getByRole("button", { name: "Reset" });
    const done = picker.getByRole("button", { name: "Done" });
    const dialog = within(document.body).getByRole("dialog", { name: "Select model" });
    dialog.style.maxWidth = "296px";
    await expect(resetButton.getBoundingClientRect().top).toBe(done.getBoundingClientRect().top);
    await expect(resetButton.getBoundingClientRect().right).toBeLessThanOrEqual(
      done.getBoundingClientRect().left,
    );
    const sort = picker.getByRole("button", { name: "Sort by coding score" });
    await expect(sort.getBoundingClientRect().right).toBeLessThanOrEqual(
      picker.getByText("Effort").getBoundingClientRect().left,
    );
    dialog.style.removeProperty("max-width");
    await expect(picker.getByRole("option", { name: "Fern 2.1" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(picker.getByRole("option", { name: "Claude Code" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.click(picker.getByRole("button", { name: "High" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "setNextModel",
        provider: "codex",
        sessionId: "root",
        selection: { model: "fern", effort: "high" },
      }),
    );
    let finishReset!: () => void;
    const reset = new Promise<void>((resolve) => {
      finishReset = resolve;
    });
    request.mockImplementationOnce(() => reset);
    try {
      await userEvent.click(resetButton);
      await expect(request).toHaveBeenLastCalledWith(
        threadCommand({
          type: "setNextModel",
          provider: "codex",
          sessionId: "root",
          selection: { model: "meadow" },
        }),
      );
      // A quick effort click belongs to the new model even before the reply.
      await userEvent.click(picker.getByRole("button", { name: "High" }));
      await expect(request).toHaveBeenLastCalledWith(
        threadCommand({
          type: "setNextModel",
          provider: "codex",
          sessionId: "root",
          selection: { model: "meadow", effort: "high" },
        }),
      );
    } finally {
      finishReset();
    }
    const meadow = picker.getByRole("option", { name: "Meadow 7.2" });
    const high = picker.getByRole("button", { name: "High" });
    const expectHigh = (model: string, sessionId = "root") =>
      expect(request).toHaveBeenLastCalledWith(
        threadCommand({
          type: "setNextModel",
          provider: "codex",
          sessionId,
          selection: { model, effort: "high" },
        }),
      );
    // The command resolves before the viewer receives the new selection.
    // Keep showing Fern until the server view changes, but target Meadow.
    await userEvent.click(meadow);
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({
        type: "setNextModel",
        provider: "codex",
        sessionId: "root",
        selection: { model: "meadow" },
      }),
    );
    await expect(meadow).not.toHaveAttribute("aria-current");
    await userEvent.click(high);
    await expectHigh("meadow");

    // Confirm the earlier work, then start from the live model with no override.
    const options = chat.options.map((option) => ({
      ...option,
      choices: [...option.choices, { id: "river", name: "River 3.0" }],
    }));
    const publish = (nextModel?: Conversation["nextModel"]) =>
      useChats.setState({ chats: { demo: { ...chat, options, nextModel } } });
    resetButton.focus();
    await userEvent.keyboard("{Enter}");
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({
        type: "setNextModel",
        provider: "codex",
        sessionId: "root",
        selection: { model: "meadow" },
      }),
    );
    publish();
    await waitFor(() => expect(meadow).toHaveAttribute("aria-current", "true"));
    await expect(picker.queryByRole("button", { name: "Reset" })).toBeNull();
    await expect(done).toHaveFocus();
    const fern = picker.getByRole("option", { name: "Fern 2.1" });
    const river = picker.getByRole("option", { name: "River 3.0" });
    // Both choices are acknowledged. Only Fern's patch has arrived when
    // the user picks High, which must still apply to River.
    await userEvent.click(fern);
    await userEvent.click(river);
    publish({ model: "fern" });
    await waitFor(() => expect(fern).toHaveAttribute("aria-current", "true"));
    await userEvent.click(high);
    await expectHigh("river");
    publish({ model: "river", effort: "high" });
    await waitFor(() => expect(river).toHaveAttribute("aria-current", "true"));
    await expect(high).toHaveAttribute("aria-pressed", "true");

    // Reset supersedes an earlier click even if that click's patch arrives first.
    await userEvent.click(fern);
    await userEvent.click(picker.getByRole("button", { name: "Reset" }));
    publish({ model: "fern" });
    await waitFor(() => expect(fern).toHaveAttribute("aria-current", "true"));
    await userEvent.click(high);
    await expectHigh("meadow");
    publish({ model: "meadow", effort: "high" });
    await waitFor(() => expect(meadow).toHaveAttribute("aria-current", "true"));

    // If only the last click fails, effort follows the preceding valid choice.
    await userEvent.click(fern);
    request.mockRejectedValueOnce(new Error("River unavailable"));
    await userEvent.click(river);
    await waitFor(() => expect(useChats.getState().error).toContain("River unavailable"));
    await userEvent.click(high);
    await expectHigh("fern");

    useChats.setState({ chats: { demo: { ...chat, nextModel: { model: "fern" } } } });
    await waitFor(() => expect(fern).toHaveAttribute("aria-current", "true"));
    request.mockRejectedValueOnce(new Error("Model unavailable"));
    await userEvent.click(meadow);
    await waitFor(() => expect(useChats.getState().error).toContain("Model unavailable"));
    await userEvent.click(high);
    await expectHigh("fern");

    await userEvent.click(meadow);
    useChats.setState({ threads: { demo: { ...thread, sessionId: "replacement" } } });
    await userEvent.click(high);
    await expectHigh("fern", "replacement");
  },
});
export const NoProviders = meta.story({
  beforeEach: () => {
    const previous = useAgents.getState();
    setInstalled(localHost, [], []);
    return () => useAgents.setState(previous, true);
  },
  render: () => (
    <ModelPicker
      thread={thread}
      chat={{ ...chat, status: "idle", options: [] }}
      onAgents={manageAgents}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    manageAgents.mockClear();
    const trigger = canvas.getByRole("button", { name: /Select model/ });
    await expect(trigger).toHaveTextContent(/^Select model$/);
    await userEvent.click(trigger);
    const page = within(document.body);
    await userEvent.click(await page.findByRole("button", { name: "Manage providers" }));
    await expect(manageAgents).toHaveBeenCalledTimes(1);
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(trigger);
    await expect(await page.findByText("No providers available")).toBeVisible();
  },
});
export const MissingAgent = meta.story({
  render: () => (
    <Composer
      thread={{ ...thread, provider: "missing", draft: "Check this" }}
      chat={{ ...chat, status: "idle", options: [] }}
      onAgents={manageAgents}
      onFiles={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    manageAgents.mockClear();
    await expect(canvas.getByRole("status")).toHaveTextContent("Select a model to start chatting.");
    await expect(canvas.getByRole("button", { name: "Send message" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Agent Providers" }));
    await expect(manageAgents).toHaveBeenCalledOnce();
    await expect(request).not.toHaveBeenCalled();
  },
});
const manageAgents = fn();

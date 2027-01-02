import { expect, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { useCodingScores } from "./codingScores";
import { Composer } from "./Composer";
import { useChats } from "./store";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chat,
  noop,
  request,
  threadCommand,
  CurrentConversation,
  PhoneConversation,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const InlineReferences = meta.story({
  render: () => (
    <Composer
      thread={{
        ...thread,
        draft: '/review $notes @"team notes.md" and  together',
        draftFiles: [{ id: "doc", at: 36 }],
      }}
      chat={{
        ...chat,
        images: [{ id: "doc", name: "outline.txt", mimeType: "text/plain", data: "b2s=" }],
      }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue(
      '/review $notes @"team notes.md" and [1. outline.txt · text/plain · 2 bytes ×] together',
    );
    await expect(canvasElement.querySelectorAll(".prompt-decoration mark")).toHaveLength(4);
    await userEvent.click(
      canvas.getByRole("button", { name: "Remove attachment, outline.txt, inline 1, 2 bytes" }),
    );
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveFocus();
    await expect(request).toHaveBeenCalledWith(threadCommand({ type: "removeImage", id: "doc" }));
  },
});
export const ReviewedContinuation = meta.story({
  render: () => (
    <Composer
      thread={thread}
      chat={{
        ...chat,
        status: "idle",
        interruptedTask: { taskId: "child:old", message: "Original task" },
      }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Review interrupted task"));
    const input = canvas.getByLabelText("Continuation instructions");
    await expect(input).toHaveValue("Original task");
    const start = canvas.getByRole("button", { name: "Start continuation" });
    await waitFor(() => {
      input.focus();
      expect(input).toHaveFocus();
    });
    await userEvent.clear(input);
    await expect(start).toBeDisabled();
    await userEvent.type(input, "Check the diff first");
    await userEvent.click(start);
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "continueTask",
        provider: thread.provider,
        taskId: "child:old",
        message: "Check the diff first",
      }),
    );
  },
});
const quotaPause = {
  id: "limit",
  resetAt: new Date(2038, 3, 20, 14, 30).getTime(),
  scheduled: false,
};
export const UsageLimit = meta.story({
  render: () => (
    <Composer thread={{ ...thread, quotaPause }} chat={chat} onFiles={noop} onAgents={noop} />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Usage limit reached");
    await userEvent.click(
      await canvas.findByRole("button", { name: "Dismiss usage limit details" }),
    );
    await expect(request).not.toHaveBeenCalled();
    await expect(canvas.getByRole("button", { name: "Resume at reset" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Show usage limit details" }));
    await userEvent.click(canvas.getByRole("button", { name: "Resume at reset" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "scheduleQuotaResume", ticket: "limit" }),
    );
    await expect(canvas.getByRole("button", { name: "Switch model" })).toBeEnabled();
  },
});
export const ScheduledResume = meta.story({
  render: () => (
    <Composer
      thread={{ ...thread, quotaPause: { ...quotaPause, scheduled: true } }}
      chat={chat}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Cancel automatic resume" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "cancelQuotaResume", ticket: "limit" }),
    );
  },
});
export const QuotaHandoff = meta.story({
  render: () => (
    <Composer
      thread={{ ...thread, quotaPause: { id: "share", scheduled: false, handoff: true } }}
      chat={chat}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("shares conversation history");
    await userEvent.click(canvas.getByRole("button", { name: "Share and continue" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "resumeQuota", ticket: "share" }),
    );
  },
});
export const ComparableModels = meta.story({
  beforeEach() {
    const scores = [
      ["gpt-7", 12],
      ["gpt-8", 90],
      ["gpt-6", 40],
    ] as const;
    useCodingScores.setState({ scores: new Map(scores) });
  },
  render: () => (
    <Composer
      thread={{
        ...thread,
        quotaPause: {
          ...quotaPause,
          source: { id: "gpt-7", name: "GPT-7" },
          limited: [["codex", "gpt-8"]],
        },
      }}
      chat={{
        ...chat,
        options: [
          {
            id: "model",
            name: "Model",
            value: "gpt-7",
            boolean: false,
            choices: [
              { id: "gpt-7", name: "GPT-7" },
              { id: "gpt-8", name: "GPT-8" },
              { id: "gpt-6", name: "GPT-6" },
            ],
          },
        ],
      }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Switch model" }));
    const picker = within(
      await within(document.body).findByRole("dialog", { name: "Select model" }),
    );
    await expect(picker.getByRole("option", { name: /GPT-6/ })).toHaveTextContent("Similar");
    await expect(picker.getByRole("option", { name: /GPT-8/ })).not.toHaveTextContent("Similar");
    // Coding scores reorder the rest. The similar model still comes first after a limit.
    const rows = () => picker.getAllByRole("option").map((row) => row.textContent);
    const before = rows();
    await userEvent.click(picker.getByRole("button", { name: "Sort by coding score" }));
    await expect(rows()).toEqual(["GPT-712", "GPT-6Similar40", "GPT-890", "Claude Code"]);
    await userEvent.click(picker.getByRole("button", { name: "Sort by coding score" }));
    await expect(rows()).toEqual(before);
  },
});
export const PhoneUsageLimit = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
  },
  render: () => (
    <Composer
      thread={{ ...thread, quotaPause: { ...quotaPause, resetAt: null } }}
      chat={chat}
      onFiles={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("button", { name: "Resume at reset" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Switch model" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Resume now" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "resumeQuota", ticket: "limit" }),
    );
  },
});
export const UncertainDelivery = meta.story({
  render: () => (
    <Composer
      thread={thread}
      chat={{
        ...chat,
        status: "idle",
        uncertainPrompt: "receipt",
        interruptedTask: { taskId: "stale", message: "Unavailable" },
        queue: [{ id: "next", text: "Next" }],
        paused: true,
      }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByText("Review interrupted task")).not.toBeInTheDocument();
    await expect(canvas.getByRole("alert")).toHaveTextContent("Retrying may run the prompt twice");
    await expect(canvas.queryByText("Resume queue")).not.toBeInTheDocument();
    await userEvent.click(canvas.getByText("Retry same prompt"));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "retryPrompt", ticket: "receipt" }),
    );
    await userEvent.click(canvas.getByText("Dismiss retry"));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "dismissPrompt", ticket: "receipt" }),
    );
  },
});
export const RetryingDelivery = meta.story({
  render: () => (
    <Composer
      thread={thread}
      chat={{ ...chat, status: "starting", uncertainPrompt: "receipt" }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByText("Retry same prompt")).not.toBeInTheDocument();
    await expect(canvas.queryByText("Dismiss retry")).not.toBeInTheDocument();
  },
});
export const PhoneUncertainDelivery = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
    useChats.setState({ chats: { demo: { ...chat, status: "idle", uncertainPrompt: "receipt" } } });
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Delivery is uncertain. Check the session first. Retrying may run the prompt twice if the agent no longer remembers it. Review delivery on your computer.",
    );
    await expect(canvas.queryByRole("button", { name: "Retry same prompt" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Dismiss retry" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Queue message" })).toBeDisabled();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const RichSuggestion = meta.story({
  render: () => (
    <Composer
      thread={thread}
      chat={{
        ...chat,
        suggestions: [{ id: "review", text: "Review result", attachments: 1 }],
      }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByRole("button", { name: /Review result .*1 attached/ }),
    ).toHaveTextContent("Tab");
    const input = canvas.getByRole("textbox", { name: "Message" });
    await expect(input).toHaveAttribute("placeholder", "Review result · 1 attached");
    await expect(input).toHaveValue("");
    await userEvent.click(input);
    await userEvent.keyboard("{Tab}");
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "useSuggestion", id: "review" }),
    );
    await expect(request).toHaveBeenCalledTimes(1);
  },
});
const suggestions = [
  { id: "checks", text: "Run checks", attachments: 0 },
  { id: "summary", text: "Summarize the changes", attachments: 0 },
  { id: "chart", text: "", attachments: 1 },
];
export const MoreSuggestions = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
    useChats.setState({ chats: { demo: { ...chat, suggestions } } });
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByLabelText("Message")).toHaveAttribute(
      "placeholder",
      "Run checks",
    );
    const trigger = canvas.getByRole("button", { name: "More suggestions" });
    const popup = within(document.body);
    await userEvent.click(trigger);
    await expect(await popup.findByRole("menu")).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "Message" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    await expect(popup.queryByRole("menu")).toBeNull();
    await userEvent.keyboard("{Enter}");
    const menu = within(await popup.findByRole("menu"));
    await expect(menu.getByRole("menuitem", { name: "Summarize the changes" })).toBeVisible();
    await expect(
      menu.getByRole("menuitem", { name: "Review attachment · 1 attached" }),
    ).toBeVisible();
    await expect(menu.queryByText("Run checks")).toBeNull();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const ReviewSuggestion = meta.story({
  beforeEach() {
    useChats.setState({ chats: { demo: { ...chat, suggestions } } });
  },
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    const editor = canvas.getByLabelText("Message");
    await userEvent.click(editor);
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByLabelText("More suggestions")).toBeNull();
    await expect(editor).not.toHaveAttribute("placeholder", "Run checks");
    await expect(request).not.toHaveBeenCalled();
    useChats.setState({
      chats: { demo: { ...chat, suggestions: suggestions.slice(1).reverse() } },
    });
    await userEvent.click(await canvas.findByRole("button", { name: "More suggestions" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Summarize the changes" }),
    );
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      threadCommand({ type: "useSuggestion", id: "summary" }),
    );
    await expect(editor).toHaveValue("");
    useChats.setState({
      threads: { demo: { ...thread, draft: "Summarize the changes" } },
      chats: { demo: { ...chat, suggestedDraftId: "summary" } },
    });
    await expect(await canvas.findByDisplayValue("Summarize the changes")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Send message" })).toBeEnabled();
    await expect(request).toHaveBeenCalledTimes(1);
  },
});
export const SuggestedCommand = meta.story({
  render: () => (
    <Composer
      thread={{ ...thread, draft: "/side Review the plan" }}
      chat={{ ...chat, suggestedDraftId: "selection" }}
      onSideChat={async () => {
        throw new Error("An unchanged suggestion must stay in the current chat");
      }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue(
      "/side Review the plan",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Send message" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "submit",
        expectedModel: "meadow",
        expectedProvider: "codex",
        text: "/side Review the plan",
        suggestedDraftId: "selection",
        links: [],
        attachmentIds: [],
      }),
    );
    await expect(request).toHaveBeenCalledTimes(1);
  },
});

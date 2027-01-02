import { expect, waitFor, within } from "storybook/test";
import preview from "../../.storybook/preview";
import {
  accountRequest,
  chat,
  CurrentConversation,
  noop,
  PhoneConversation,
  request,
  setupWorkspace,
  thread,
  threadCommand,
  unavailableAccount,
  workspaceFrame,
} from "../../.storybook/workspace";
import { workspaceCapabilities } from "../platform/platform";
import { AgentFailure, ArchivedConversation } from "./AgentFailure";
import { Composer } from "./Composer";
import { useChats } from "./store";

const meta = preview.meta({
  title: "Workspace/Agent failures",
  beforeEach() {
    // Another story in the same window can leave a model list in the idle picker.
    sessionStorage.clear();
    return setupWorkspace();
  },
  decorators: [workspaceFrame],
});

const queue = [{ id: "waiting", text: "Review the build", images: [] }];
const signIn = {
  kind: "signIn",
  text: "This agent needs you to sign in before it can answer.",
} as const;
const outdated = {
  kind: "incompatible",
  text: "This version of the agent does not work with this version of Tuki. Update the agent in Settings > Agent Providers, or update Tuki.",
} as const;
const waiting = {
  ...chat,
  status: "idle",
  paused: true,
  queueRevision: "reviewed",
  queue,
  options: [],
  canHandoff: true,
} as const;
const onPhone = () => {
  window.tuki.capabilities = {};
};
const show = (changes: object, state: object = waiting) =>
  useChats.setState({
    threads: { demo: { ...thread, ...changes } },
    chats: { demo: { ...chat, ...state } },
  });

export const SignInRequired = meta.story({
  beforeEach: () => show({ agentFailure: signIn }),
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("needs you to sign in");
    await userEvent.click(await canvas.findByRole("button", { name: "Dismiss agent error" }));
    await expect(request).not.toHaveBeenCalled();
    await expect(canvas.getByRole("button", { name: /^Sign in to / })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Show agent error" }));
    accountRequest.mockResolvedValueOnce({ ...unavailableAccount, state: "unauthenticated" });
    await userEvent.click(canvas.getByRole("button", { name: /^Sign in to / }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByText("unauthenticated")).toBeVisible();
    await expect(dialog.queryByText("Resume queue")).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.querySelector("[role=dialog]")).toBeNull());
    await expect(canvas.getByRole("alert")).toBeVisible();
  },
});

export const SignedInWithQueue = meta.story({
  beforeEach: () =>
    show(
      { agentFailure: signIn, handoffPosition: 3 },
      { ...waiting, resumeHistoryRecipient: "Codex" },
    ),
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    accountRequest.mockResolvedValueOnce({
      ...unavailableAccount,
      state: "authenticated / Work (active)",
    });
    await userEvent.click(canvas.getByRole("button", { name: /^Sign in to / }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    const resume = await dialog.findByRole("button", { name: "Resume queue" });
    await expect(resume).toBeEnabled();
    await expect(resume).toHaveAccessibleDescription(
      "Resuming sends queued messages and conversation history to Codex.",
    );
    await expect(request).not.toHaveBeenCalled();
  },
});

export const OutdatedAgent = meta.story({
  beforeEach: () => show({ agentFailure: outdated }),
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Update the agent");
    await expect(canvas.getByRole("button", { name: "Agent Providers" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Switch agent" }));
    const picker = within(await within(document.body).findByRole("dialog"));
    await expect(picker.getByText(/Queued messages stay paused.*Resuming.*history/)).toBeVisible();
    for (const option of picker.getAllByRole("option"))
      await expect(option).not.toHaveAttribute("aria-disabled", "true");
  },
});

export const FirstMessagePaused = meta.story({
  beforeEach: () =>
    show(
      { agentFailure: outdated, sessionId: undefined },
      { ...waiting, entries: [], canHandoff: false },
    ),
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByRole("button", { name: "Resume queue" }),
    ).not.toHaveAccessibleDescription();
    await userEvent.click(canvas.getByRole("button", { name: "Switch agent" }));
    const picker = await within(document.body).findByRole("dialog");
    await expect(picker).toHaveTextContent("Queued messages stay paused");
    await expect(picker).not.toHaveTextContent(/history/);
    await expect(within(picker).getAllByRole("option")).toHaveLength(2);
  },
});

// Agent Providers cannot fix a problem in the project or its session setup.
export const SetupProblem = meta.story({
  render: () => (
    <AgentFailure
      thread={{
        ...thread,
        agentFailure: {
          kind: "other",
          text: "Could not read project instructions. Review the Project section in Contexts.",
        },
      }}
      chat={{ ...chat, status: "idle" }}
      signIn={noop}
      onAgents={noop}
      switchAgent={noop}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Review the Project section");
    await expect(canvas.queryByRole("button", { name: "Agent Providers" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: /^Sign in/ })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Switch agent" })).toBeEnabled();
  },
});

export const RetryHidesTheOldReason = meta.story({
  render: () => (
    <Composer
      thread={{ ...thread, agentFailure: outdated }}
      chat={{ ...chat, status: "starting", queue, options: [] }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(canvas.getByText("Review the build")).toBeVisible();
  },
});

export const PhoneSignInRequired = meta.story({
  tags: ["phone"],
  beforeEach() {
    onPhone();
    show({ agentFailure: { kind: "sessionSetup", text: "MCP server 1: Use a unique name." } });
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/review Session setup/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Session setup" })).toBeNull();
    show({ agentFailure: signIn });
    await expect(await canvas.findByText(signIn.text)).toBeVisible();
    await expect(canvas.getByText(/Sign in on the computer running Tuki/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /^Sign in/ })).toBeNull();
    const resume = canvas.getByRole("button", { name: "Resume queue" });
    const clear = canvas.getByRole("button", { name: "Clear queue" });
    await expect(resume).toBeEnabled();
    await expect(clear).toBeVisible();
    await expect(clear.getBoundingClientRect().top).toBeLessThan(
      resume.getBoundingClientRect().bottom,
    );
    await expect(clear.getBoundingClientRect().bottom).toBeGreaterThan(
      resume.getBoundingClientRect().top,
    );
  },
});

export const Archived = meta.story({
  beforeEach: () => show({ archived: true, draft: "Finish the summary" }, chat),
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("This conversation is archived")).toBeVisible();
    await expect(canvas.getByText(/unsent message is saved/)).toBeVisible();
    await expect(canvas.queryByRole("textbox", { name: "Message" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Reuse prompt" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Restore conversation" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      threadCommand({ type: "setArchived", archived: false }),
    );
  },
});

// A paired workspace shares the thread menu, so it can restore as well.
export const PairedArchived = meta.story({
  beforeEach() {
    window.tuki.capabilities = workspaceCapabilities;
  },
  render: () => <ArchivedConversation thread={{ ...thread, archived: true }} chat={chat} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Restore conversation" })).toBeEnabled();
    await expect(canvas.queryByText(/unsent message is saved/)).toBeNull();
  },
});

export const PhoneArchived = meta.story({
  tags: ["phone"],
  beforeEach() {
    onPhone();
    show({ archived: true }, chat);
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/Restore it on the computer/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Restore conversation" })).toBeNull();
    await expect(canvas.queryByRole("textbox", { name: "Message" })).toBeNull();
  },
});

const mode = (value: string) => ({
  id: "mode",
  name: "Approval mode",
  value,
  boolean: false,
  choices: [
    { id: "default", name: "Default" },
    { id: "acceptEdits", name: "Accept Edits" },
    { id: "bypassPermissions", name: "Bypass Permissions" },
  ],
});

const warnings = [
  "Approvals changed from Full access to Read-only when the agent reconnected. Choose the mode again if you still want it.",
  "Ignored setting: computer_use.windows.always_allowed_app_ids",
  "Under-development features enabled: mcp_2026_07_28",
];
function showWarnings() {
  show(
    {},
    {
      ...chat,
      entries: warnings.map((text, index) => ({
        type: "notice",
        threadId: "demo",
        position: index + 1,
        time: 1,
        text,
      })),
    },
  );
}

export const ChatWarnings = meta.story({
  beforeEach: showWarnings,
  render: () => <CurrentConversation />,
  play: async ({ canvas }) => {
    for (const text of warnings) await expect(await canvas.findByText(text)).toBeVisible();
  },
});

export const ApprovalModeChanged = meta.story({
  beforeEach: () =>
    show(
      {},
      {
        ...chat,
        options: [...chat.options, mode("default")],
        entries: [
          ...chat.entries,
          {
            type: "notice",
            threadId: "demo",
            position: 90,
            time: 0,
            text: "Approvals changed from Accept Edits to Default when the agent reconnected. Choose the mode again if you still want it.",
          },
        ],
      },
    ),
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(/Approvals changed from Accept Edits/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /^Select model/ }));
    await expect(
      await within(document.body).findByRole("combobox", { name: "Access" }),
    ).toHaveDisplayValue("Default");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector("[role=dialog]")).toBeNull());
    await expect(canvas.getByRole("button", { name: /^Select model/ })).toBeVisible();
  },
});

export const PhoneApprovalMode = meta.story({
  tags: ["phone"],
  beforeEach() {
    onPhone();
    show({}, { ...chat, options: [...chat.options, mode("acceptEdits")] });
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas }) => {
    await waitFor(() => expect(document.querySelector(".phone-model")).toBeVisible());
    await expect(canvas.queryByText("Accept Edits")).toBeNull();
    await expect(canvas.queryByRole("button", { name: /^Approvals/ })).toBeNull();
    show({}, { ...chat, options: [...chat.options, mode("manual")] });
    await waitFor(() => expect(canvas.queryByText("Accept Edits")).toBeNull());
    await expect(canvas.queryByText(/^manual$/i)).toBeNull();
    await expect(canvas.queryByTitle(/manual/i)).toBeNull();
    show({}, { ...chat, options: [...chat.options, mode("acceptEdits")] });
    await waitFor(() => expect(document.querySelector(".phone-model")).toBeVisible());
    await expect(canvas.queryByText("Accept Edits")).toBeNull();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
});

export const RefusedClear = meta.story({
  beforeEach: () =>
    show(
      {},
      {
        ...chat,
        entries: [
          { type: "user", threadId: "demo", position: 90, time: 0, text: "/clear" },
          {
            type: "notice",
            threadId: "demo",
            position: 91,
            time: 0,
            newThread: true,
            text: "This agent cannot clear a conversation in Tuki. Start a new thread to begin with an empty history.",
          },
        ],
      },
    ),
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New thread" }));
    await expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ type: "newThread", root: thread.workspace }),
    );
  },
});

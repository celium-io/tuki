import { expect, within, waitFor } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import { Chat } from "../app/WorkArea";
import { Composer } from "./Composer";
import { useChats } from "./store";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chat,
  noop,
  setDraft,
  request,
  threadCommand,
  CurrentConversation,
  fastOption,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const LiveSettings = meta.story({
  render: function Settings() {
    const status = useChats((s) => s.chats[thread.id]?.status ?? chat.status);
    return (
      <Composer
        thread={thread}
        chat={{
          ...chat,
          status,
          approvalRevision: "live-revision",
          options: [
            ...chat.options,
            {
              id: "mode",
              name: "Approval",
              boolean: false,
              value: "plan",
              choices: [
                { id: "plan", name: "Plan" },
                { id: "default", name: "Manual" },
                { id: "custom-review", name: "Project review" },
                { id: "bypassPermissions", name: "Bypass review" },
              ],
            },
            fastOption,
          ],
        }}
        onFiles={noop}
        onAgents={noop}
      />
    );
  },
  play: async ({ canvas, userEvent }) => {
    const settings = canvas.getByRole("button", { name: /Select model,/ });
    await userEvent.click(settings);
    const picker = within(
      await within(document.body).findByRole("dialog", { name: "Select model" }),
    );
    const approvals = { name: "Approvals" };
    const responses = { name: "Speed" };
    await expect(picker.getByRole("button", { name: "Plan" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(picker.getByRole("button", { name: "Standard" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    useChats.setState({ chats: { demo: { ...chat, status: "working" } } });
    await waitFor(() => expect(picker.queryByRole("group", approvals)).toBeNull());
    await expect(picker.queryByRole("group", responses)).toBeNull();
    await expect(settings).toBeEnabled();
    useChats.setState({ chats: { demo: chat } });
    const mode = within(await picker.findByRole("group", approvals));
    const fast = within(picker.getByRole("group", responses));
    const page = within(document.body);
    await userEvent.click(mode.getByRole("button", { name: "Project review" }));
    await expect(await page.findByRole("dialog", { name: "Change approvals?" })).toHaveTextContent(
      "custom-review",
    );
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    await expect(request).not.toHaveBeenCalled();
    await expect(mode.getByRole("button", { name: "Plan" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(mode.getByRole("button", { name: "Project review" }));
    await userEvent.click(await page.findByRole("button", { name: "Change approvals" }));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({ type: "confirmApproval", value: "custom-review", revision: "live-revision" }),
    );
    await userEvent.click(mode.getByRole("button", { name: "Manual" }));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({ type: "setOption", configId: "mode", value: "default" }),
    );
    await userEvent.click(fast.getByRole("button", { name: "Fast" }));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({ type: "setOption", configId: "fast", value: "true" }),
    );
    await userEvent.click(mode.getByRole("button", { name: "Full access" }));
    await expect(await page.findByRole("dialog", { name: "Allow full access?" })).toHaveTextContent(
      "this session",
    );
    await expect(request).toHaveBeenCalledTimes(3);
    await userEvent.click(page.getByRole("button", { name: "Allow full access" }));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({
        type: "confirmApproval",
        value: "bypassPermissions",
        revision: "live-revision",
      }),
    );
  },
});
export const Compose = meta.story({
  render: () => <Composer thread={thread} chat={chat} onFiles={noop} onAgents={noop} />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByLabelText("Workspace tools")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: /Select model, Codex, Meadow 7.2/ }));
    const picker = within(
      await within(document.body).findByRole("dialog", { name: "Select model" }),
    );
    await expect(picker.getAllByRole("option").map((row) => row.textContent)).toEqual([
      "Meadow 7.2",
      "Fern 2.1",
      "Claude Code",
    ]);
    const filter = within(picker.getByRole("group", { name: "Filter by provider" }));
    await userEvent.click(filter.getByRole("button", { name: "Codex" }));
    await expect(picker.queryByRole("option", { name: "Claude Code" })).toBeNull();
    await expect(filter.getByRole("button", { name: "Codex" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(filter.getByRole("button", { name: "All" }));
    await expect(picker.getByRole("option", { name: "Claude Code" })).toBeVisible();
    const search = picker.getByRole("combobox");
    await userEvent.type(search, "claude code");
    await expect(picker.getAllByRole("option").map((row) => row.textContent)).toEqual([
      "Claude Code",
    ]);
    await userEvent.clear(search);
    await userEvent.type(search, "Meadow 7.2");
    await expect(picker.getByRole("option", { name: "Meadow 7.2" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(picker.queryByRole("button", { name: "Manage providers" })).toBeNull();
  },
});
export const AgentHandoff = meta.story({
  render: () => (
    <Composer
      thread={{ ...thread, draft: "Check the tests" }}
      chat={{
        ...chat,
        canHandoff: true,
        liveChildren: [],
        browserAccess: true,
        workspaceTools: { revision: "current", enabled: true },
      }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Select model,/ }));
    const menu = within(await within(document.body).findByRole("dialog", { name: "Select model" }));
    await expect(menu.getByText(/shares history on your next message/)).toBeVisible();
    await userEvent.click(menu.getByRole("option", { name: "Claude Code" }));
    await expect(request).toHaveBeenCalledTimes(1);
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "selectModel",
        from: "codex",
        provider: "claude",
        model: null,
        handoff: true,
      }),
    );
    await expect(canvas.getByLabelText("Message")).toHaveValue("Check the tests");
  },
});
export const FirstPrompt = meta.story({
  beforeEach() {
    useChats.setState({
      threads: { demo: { ...thread, transient: true } },
      chats: { demo: { ...chat, entries: [] } },
    });
  },
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    const input = canvas.getByLabelText("Message");
    const send = canvas.getByRole("button", { name: "Send message" });
    await expect(input).toHaveAttribute("placeholder", "Ask anything…");
    await expect(send).toBeDisabled();
    await userEvent.type(input, "Show the route");
    await expect(setDraft).toHaveBeenLastCalledWith(thread.id, "Show the route");
    await expect(input).toHaveValue("Show the route");
    const picker = within(canvas.getByRole("heading", { level: 1 })).getByRole("button");
    await expect(picker).toBeDisabled();
    useChats.setState({ threads: { demo: { ...thread, draft: "Show the route" } } });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.click(send);
    await checked(
      expect(request).toHaveBeenCalledExactlyOnceWith(
        threadCommand({
          type: "submit",
          expectedModel: "meadow",
          text: "Show the route",
          expectedProvider: "codex",
          links: [],
          attachmentIds: [],
        }),
      ),
      { firstPrompt: request.mock.calls },
    );
  },
});
export const PreparingAgent = meta.story({
  render: () => (
    <Chat
      thread={{ ...thread, sessionId: undefined, draft: "Check this" }}
      chat={{ ...chat, status: "starting", preparing: true, options: [fastOption], entries: [] }}
      onFile={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("status")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Select model, Codex" }));
    const picker = within(
      await within(document.body).findByRole("dialog", { name: "Select model" }),
    );
    await expect(picker.queryByRole("button", { name: "Manage providers" })).toBeNull();
    await expect(picker.queryByRole("option", { name: /Start session/ })).toBeNull();
    await expect(picker.queryByRole("group", { name: "Speed" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByLabelText("Queue message")).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Stop" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Send message" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "submit",
        expectedProvider: "codex",
        text: "Check this",
        links: [],
        attachmentIds: [],
      }),
    );
  },
});
export const SentWhileStarting = meta.story({
  render: () => (
    <Chat
      thread={{ ...thread, provider: "claude", sessionId: undefined }}
      chat={{
        ...chat,
        status: "starting",
        preparing: true,
        startingAt: Date.now() - 12_000,
        options: [],
        entries: [],
        queue: [{ id: "first", text: "Check this" }],
      }}
      onFile={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent(
        "Your message is queued. Stop keeps it in the queue.",
      ),
    );
    await expect(canvas.queryByRole("heading", { level: 1 })).toBeNull();
    await expect(canvas.getByRole("region", { name: "Sending message" })).toHaveTextContent(
      "Check this",
    );
    await expect(canvas.queryByRole("region", { name: "Queued messages" })).toBeNull();
    await expect(canvas.queryByText(/Starting Claude/)).toBeNull();
    await expect(canvas.getByRole("button", { name: "Select model, Claude Code" })).toBeDisabled();
    await expect(canvas.queryByLabelText("Send message")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Stop" }));
    await expect(request).toHaveBeenCalledWith(threadCommand({ type: "stop" }));
  },
});

import { expect, waitFor, within } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import { Chat } from "../app/WorkArea";
import { CheckpointDialog } from "./MessageCheckpoint";
import { Checkpoints } from "./SessionDialogs";
import { useChats } from "./store";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  tool,
  chat,
  noop,
  request,
  threadCommand,
  CurrentConversation,
  PhoneConversation,
  workEntry,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

const label = "Review `routes.js` " + "before merging ".repeat(10);
export const CheckpointExcerpt = meta.story({
  render: () => (
    <Checkpoints
      thread={thread}
      chat={{
        ...chat,
        entries: [{ ...chat.entries[0]!, type: "user", text: label, messageId: "a" }],
      }}
      close={noop}
    />
  ),
  play: async () => {
    const dialog = within(document.body);
    await expect(
      await dialog.findByText(/^Review routes[.]js (before merging )*before( merging)?…$/),
    ).toBeVisible();
  },
});

export const Timeline = meta.story({
  render: function TimelineDialog() {
    const current = useChats((s) => s.chats.demo);
    return <Checkpoints thread={thread} chat={current ?? chat} close={noop} />;
  },
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    const forkOnly = { ...chat, cursors: chat.cursors?.map((c) => ({ ...c, rewind: false })) };
    useChats.setState({
      chats: {
        demo: {
          ...forkOnly,
          entries: [{ ...chat.entries[0]!, type: "user", text: label, messageId: "a" }],
        },
      },
    });
    await expect(
      await dialog.findByText("Fork creates a subthread. Project files stay as they are."),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Fork here" })).toBeEnabled();
    await expect(dialog.queryByRole("button", { name: "Rewind here" })).toBeNull();
    await expect(
      dialog.getByText(/^Review routes[.]js (before merging )*before( merging)?…$/),
    ).toBeVisible();
    useChats.setState({ chats: { demo: chat } });
    await userEvent.click(await dialog.findByRole("button", { name: "Rewind here" }));
    await userEvent.click(dialog.getByRole("button", { name: "Confirm rewind" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "rewindThread", cursorId: "point" }),
    );
  },
});
export const RestoredCheckpoint = meta.story({
  render: () => (
    <Checkpoints
      thread={{ ...thread, restoredThrough: 4 }}
      chat={{
        ...chat,
        entries: [
          { ...tool, position: 4, title: "Imported build", attachments: [] },
          { ...workEntry, id: "build", position: 5, owner: "worker", title: "Child build" },
          { ...tool, position: 6, title: "Current build", attachments: [] },
        ],
        cursors: [
          {
            type: "cursor",
            anchor: "tool:build",
            cursorId: "new",
            before: false,
            fork: true,
            rewind: true,
          },
        ],
      }}
      close={noop}
    />
  ),
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    const checkpoint = (await dialog.findByText("Current build")).closest("p");
    await expect(checkpoint).toBeVisible();
    await expect(checkpoint).toHaveTextContent("After / Current build");
    await expect(dialog.queryByText(/Imported build/)).toBeNull();
    await expect(dialog.queryByText(/Child build/)).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Fork here" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "forkThread", cursorId: "new" }),
    );
  },
});
function prepareCheckpointConversation() {
  const point = { ...chat.cursors![0]!, before: true };
  const original = {
    threadId: "demo",
    position: 1,
    time: thread.updated,
    type: "user" as const,
    messageId: "a",
    text: "Check the path to the campsite",
    images: [{ name: "trail.txt", mimeType: "text/plain", data: "b2s=" }],
  };
  useChats.setState({
    threads: { demo: { ...thread, draftRevision: 2 } },
    chats: {
      demo: {
        ...chat,
        checkpointRevision: "review",
        cursors: [point],
        entries: [
          original,
          chat.entries[1]!,
          { ...original, position: 3, messageId: "b", text: "Compare routes", images: [] },
          { ...original, position: 4, messageId: "c", text: "Add a rest stop", images: [] },
        ],
      },
    },
  });
  return original;
}

export const ForkWorktree = meta.story({
  render: () => <CurrentConversation />,
  play: async ({ userEvent, canvas }) => {
    prepareCheckpointConversation();
    request.mockResolvedValueOnce({
      bases: [{ name: "refs/heads/main", commit: "b37ad482".repeat(5) }],
      checkouts: [],
      canMoveDraft: false,
    });
    await userEvent.click(await canvas.findByRole("button", { name: "Fork from here" }));
    const dialog = within(
      await within(document.body).findByRole("dialog", { name: "Fork from here?" }),
    );
    await userEvent.selectOptions(dialog.getByLabelText("Fork location"), "worktree");
    const confirm = dialog.getByRole("button", { name: "Fork from here" });
    await expect(confirm).toBeDisabled();
    await userEvent.type(await dialog.findByLabelText("New branch"), "alternate-trail");
    await expect(dialog.getByLabelText("Start from")).toHaveDisplayValue(/main.*b37ad482/);
    await expect(confirm).toBeEnabled();
    await expect(request).toHaveBeenCalledTimes(1);
  },
});

export const EditEarlierMessage = meta.story({
  render: () => <CurrentConversation />,
  play: async ({ userEvent, mount }) => {
    const original = prepareCheckpointConversation();
    const point = { revision: "review", edit: "point", fork: "point" };
    await mount(
      <CheckpointDialog
        review={{ entry: original, point, edit: true, opener: document.createElement("button") }}
        current={{ ...point, revision: "changed" }}
        chat={useChats.getState().chats.demo!}
        close={noop}
      />,
    );
    const stale = within(await within(document.body).findByRole("dialog"));
    await expect(stale.getByRole("alert")).toHaveTextContent("review the message again");
    await expect(stale.getByRole("button", { name: "Edit from here" })).toBeDisabled();
    await expect(stale.getByRole("button", { name: "Fork instead" })).toBeDisabled();

    const canvas = await mount(<CurrentConversation />);
    await userEvent.click(await canvas.findByRole("button", { name: "Edit from here" }));
    const dialog = within(
      await within(document.body).findByRole("dialog", { name: "Edit from here?" }),
    );
    await expect(dialog.getByText("trail.txt")).toBeVisible();
    await expect(dialog.getByText(/2 later prompts/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Fork instead" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Edit from here" })).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
  },
});

export const UncertainCheckpoint = meta.story({
  render: () => (
    <Checkpoints thread={thread} chat={{ ...chat, uncertainPrompt: "receipt" }} close={noop} />
  ),
  play: async () => {
    const dialog = within(document.body);
    await expect(await dialog.findByRole("button", { name: "Rewind here" })).toBeDisabled();
    await expect(dialog.getByText("Resolve the previous prompt before rewinding.")).toBeVisible();
  },
});
export const NoCheckpoints = meta.story({
  render: () => <Checkpoints thread={thread} chat={{ ...chat, cursors: [] }} close={noop} />,
  play: async () => {
    const ui = within(document.body);
    await expect(
      await ui.findByText("No available checkpoints in the local transcript."),
    ).toBeVisible();
    await expect(ui.queryByText("Rewind here")).toBeNull();
    await expect(ui.queryByText("Fork here")).toBeNull();
  },
});
export const ReviewRewind = meta.story({
  render: () => <Checkpoints thread={thread} chat={chat} close={noop} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await userEvent.click(await ui.findByRole("button", { name: "Rewind here" }));
    const checkpoint = ui.getByText("Review changes").closest("p");
    await expect(checkpoint).toBeVisible();
    await expect(checkpoint).toHaveTextContent("After / Review changes");
    await expect(ui.getByRole("button", { name: "Confirm rewind" })).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const LiveProgress = meta.story({
  render: () => (
    <Chat thread={thread} chat={{ ...chat, status: "working" }} onFile={noop} onAgents={noop} />
  ),
  play: async ({ canvas, canvasElement }) => {
    const status = canvas.getByRole("status");
    await expect(status).toHaveTextContent("Thinking…");
    await expect(canvasElement.querySelector(".transcript")).toContainElement(status);
    await expect(canvasElement.querySelector(".composer-area")).not.toContainElement(status);
    await expect(canvas.getByRole("button", { name: "Stop" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Steer" })).toBeNull();
  },
});
const active = {
  ...chat,
  status: "working" as const,
  steeringTurn: "turn-1",
  queue: [{ id: "follow-up", text: "Write a short summary" }],
};
const direction = "Check only the changed tests.";
function prepareSteering() {
  useChats.setState({
    threads: { demo: { ...thread, draft: "Keep this draft" } },
    chats: { demo: active },
  });
}

export const SteerCurrentTurn = meta.story({
  beforeEach: prepareSteering,
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Steer" }));
    const ui = within(document.body);
    await expect(await ui.findByRole("button", { name: "Send direction" })).toBeDisabled();
    await userEvent.type(ui.getByLabelText("Direction"), direction);
    await userEvent.click(ui.getByRole("button", { name: "Cancel" }));
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Steer" }));
    await userEvent.type(await ui.findByLabelText("Direction"), direction);
    await expect(ui.getByRole("button", { name: "Send direction" })).toBeEnabled();
  },
});
export const SteeringRejected = meta.story({
  beforeEach: prepareSteering,
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    let reject!: (error: Error) => void;
    request.mockReturnValueOnce(
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Steer" }));
    const ui = within(document.body);
    await userEvent.type(await ui.findByLabelText("Direction"), direction);
    await userEvent.click(ui.getByRole("button", { name: "Send direction" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      threadCommand({ type: "steer", turnId: "turn-1", text: direction }),
    );
    await expect(ui.getByRole("button", { name: "Sending..." })).toBeDisabled();
    reject(new Error("The agent did not accept this direction."));
    await expect(await ui.findByRole("alert")).toHaveTextContent(
      "The agent did not accept this direction.",
    );
    await expect(ui.getByLabelText("Direction")).toHaveValue(direction);
  },
});
export const SteeringOnPhone = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
    prepareSteering();
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Steer" }));
    const ui = within(document.body);
    await userEvent.type(await ui.findByLabelText("Direction"), direction);
    await userEvent.click(ui.getByRole("button", { name: "Send direction" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      threadCommand({ type: "steer", turnId: "turn-1", text: direction }),
    );
    await waitFor(() => expect(ui.queryByRole("dialog")).toBeNull());
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue("Keep this draft");
    await expect(canvas.getByText("Write a short summary")).toBeVisible();
  },
});
export const SteeringExpired = meta.story({
  beforeEach: prepareSteering,
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Steer" }));
    const ui = within(document.body);
    await userEvent.type(await ui.findByLabelText("Direction"), direction);
    useChats.setState({ chats: { demo: { ...active, steeringTurn: "turn-2" } } });
    await expect(await ui.findByRole("alert")).toHaveTextContent(
      "This turn is no longer available.",
    );
    await expect(ui.getByRole("button", { name: "Send direction" })).toBeDisabled();
    await expect(ui.getByLabelText("Direction")).toHaveValue(direction);
    await expect(request).not.toHaveBeenCalled();
  },
});
export const PhoneApproval = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          status: "working",
          permissions: [
            {
              type: "permission",
              requestId: "review",
              owner: "Reviewer0123456789abcdefghijklmnopqrstuvwxyz0123456789",
              title: "Write a file",
              detail: "routes/trails/alternate-crossing-near-the-reservoir.md",
              options: [
                { id: "deny", kind: "reject_once", name: "Deny" },
                { id: "once", kind: "allow_once", name: "Allow once" },
              ],
            },
          ],
        },
      },
    });
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas, userEvent }) => {
    const approval = await canvas.findByRole("group", { name: "Approval required" });
    await expect(approval).toHaveTextContent(
      "Subagent Reviewer0123456789abcdefghijklmnopqrstuvwxyz0123456789",
    );
    await expect(approval).toHaveTextContent("alternate-crossing-near-the-reservoir.md");
    await expect(approval.scrollWidth).toBeLessThanOrEqual(approval.clientWidth);
    const deny = within(approval).getByRole("button", { name: "Deny" });
    await userEvent.click(deny);
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "respond", requestId: "review", optionId: "deny" }),
    );
    await userEvent.unhover(deny);
  },
});
export const WaitingForApproval = meta.story({
  beforeEach() {
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          status: "working",
          permissions: [
            {
              type: "permission",
              requestId: "file",
              title: "Write the route file",
              detail: "routes.md",
              options: [{ id: "allow", kind: "allow_once", name: "Allow once" }],
            },
          ],
        },
      },
    });
  },
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    const approval = canvas.getByRole("group", { name: "Approval required" });
    const status = await canvas.findByRole("status");
    await checked(expect(approval).toContainElement(status), {
      approvalStatus: approval.contains(status) ? status.textContent : null,
    });
    await expect(status).toHaveTextContent("Waiting for approval");
    await expect(approval).toHaveTextContent("routes.md");
    await expect(getComputedStyle(approval.querySelector("pre")!).fontVariantLigatures).toBe(
      "none",
    );
    await expect(approval).toHaveTextContent("Main agent");
    await userEvent.click(canvas.getByText("Cancel request"));
    await checked(
      expect(request).toHaveBeenCalledExactlyOnceWith(
        threadCommand({ type: "respond", requestId: "file", optionId: null }),
      ),
      { cancellation: request.mock.calls },
    );
  },
});
export const ReplaceFile = meta.story({
  beforeEach() {
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          status: "working",
          permissions: [
            {
              type: "permission",
              requestId: "host-review",
              title: "Replace project file",
              presentation: "patch",
              detail: "Replace routes.txt\n@@ -1,2 +1,2 @@\n Home\n-Lake\n+Garden\n",
              options: [{ id: "once", kind: "allow_once", name: "Allow once" }],
            },
          ],
        },
      },
    });
  },
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    const patch = await canvas.findByLabelText("Proposed changes");
    await expect(patch).toHaveTextContent("-Lake");
    await expect(patch).toHaveTextContent("+Garden");
    await userEvent.click(canvas.getByRole("button", { name: "Deny" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      threadCommand({ type: "respond", requestId: "host-review", optionId: null }),
    );
  },
});
export const WaitingForAnswer = meta.story({
  beforeEach() {
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          status: "working",
          permissions: [
            {
              type: "question",
              requestId: "route",
              message: "Which route should I review?",
              url: null,
              schema: JSON.stringify({
                type: "object",
                properties: {
                  route: { type: "string", title: "Route", enum: ["River", "Hill"] },
                },
                required: ["route"],
              }),
            },
          ],
        },
      },
    });
  },
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("status")).toHaveTextContent("Waiting for your answer");
    const route = canvas.getByRole("radio", { name: "River" });
    await expect(route).toBeRequired();
    await userEvent.click(route);
    await expect(route).toBeChecked();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const Stopping = meta.story({
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    useChats.setState({ chats: { demo: { ...chat, status: "starting", importing: true } } });
    await expect(await canvas.findByText("Importing conversation…")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Cancel import" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Stop" })).toBeNull();
    useChats.setState({ chats: { demo: { ...chat, status: "working" } } });
    await userEvent.click(await canvas.findByRole("button", { name: "Stop" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith(threadCommand({ type: "stop" }));
    useChats.setState({ chats: { demo: { ...chat, status: "stopping" } } });
    await expect(await canvas.findByText("Stopping…")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Stop" })).toHaveAttribute(
      "title",
      "Disconnect",
    );
  },
});
export const Rewinding = meta.story({
  render: () => (
    <Chat thread={thread} chat={{ ...chat, status: "rewinding" }} onFile={noop} onAgents={noop} />
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("status")).toHaveTextContent("Rewinding…");
    await expect(canvas.getByRole("button", { name: /Select model/ })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Stop" })).toBeEnabled();
  },
});

import { expect } from "storybook/test";
import { createHost, HostContext } from "../host/host";
import preview from "../../.storybook/preview";
import { Composer } from "./Composer";
import { PromptQueue, ResumeQueueButton } from "./PromptQueue";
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
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const Commands = meta.story({
  render: () => (
    <Composer thread={{ ...thread, draft: "/re" }} chat={chat} onFiles={noop} onAgents={noop} />
  ),
  play: async ({ canvas, userEvent }) => {
    useChats.setState({ threads: { demo: { ...thread, draft: "/re" } } });
    await userEvent.click(canvas.getByRole("textbox", { name: "Message" }));
    const option = canvas.getByRole("option", { name: /\/review.*Review changes/ });
    await expect(option).toHaveAttribute("aria-selected", "true");
    await userEvent.click(option);
    await expect(setDraft).toHaveBeenCalledWith("demo", "/review ");
    await expect(request).not.toHaveBeenCalled();
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveFocus();
  },
});
export const LongQueue = meta.story({
  render: () => (
    <PromptQueue
      id={thread.id}
      chat={{
        ...chat,
        status: "working",
        queue: ["Read notes", "Write tests", "Fix search", "Check results"].map((text, i) => ({
          id: String(i),
          text,
        })),
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const toggle = canvas.getByRole("button", { name: "Show all 4 queued messages" });
    await expect(canvas.getByText("Read notes")).toBeVisible();
    await expect(canvas.queryByText("Check results")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Edit queued prompt" }));
    const editor = canvas.getByRole("textbox", { name: "Queued message" });
    await expect(editor).toHaveFocus();
    await expect(editor).toHaveValue("Read notes");
    await userEvent.click(canvas.getByRole("button", { name: "Cancel edit" }));
    await userEvent.click(toggle);
    await expect(canvas.getByText("Check results")).toBeVisible();
    await userEvent.click(toggle);
    await expect(canvas.queryByText("Check results")).toBeNull();
  },
});
export const Queue = meta.story({
  render: () => (
    <Composer
      thread={thread}
      chat={{ ...chat, status: "working", queue: [{ id: "pending", text: "Run tests" }] }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Remove queued prompt" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "removeQueued", id: "pending" }),
    );
  },
});
export const ReviewQueue = meta.story({
  tags: ["phone"],
  render: () => (
    <PromptQueue
      id={thread.id}
      chat={{
        ...chat,
        paused: true,
        queue: [
          {
            id: "first",
            text: "Check the trail notes before the next meeting.\nStart at the north gate.",
            images: [{ name: "North.txt", mimeType: "text/plain", data: "YQ==" }],
          },
          {
            id: "second",
            text: "",
            images: [
              { name: "South.txt", mimeType: "text/plain", data: "b2s=" },
              { mimeType: "image/png", data: "YWJj" },
            ],
          },
        ],
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const review = canvas.getByRole("button", { name: /Review queued prompt 1,/ });
    await userEvent.click(review);
    await expect(canvas.getByRole("listitem")).toHaveTextContent("North.txt · text/plain · 1 byte");
    await userEvent.click(
      canvas.getByRole("button", {
        name: "Review queued prompt 2, Attachment South.txt, Pasted image",
      }),
    );
    await expect(review).toHaveAttribute("aria-expanded", "false");
    const files = canvas.getAllByRole("listitem");
    await expect(files[0]).toHaveTextContent("South.txt · text/plain · 2 bytes");
    await expect(files[1]).toHaveTextContent("Pasted image · image/png · 3 bytes");
    await expect(canvas.queryByText(/can't take a direction/)).toBeNull();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const EditQueue = meta.story({
  render: () => (
    <PromptQueue
      id={thread.id}
      chat={{
        ...chat,
        status: "working",
        queue: [
          {
            id: "a",
            text: "Reproduce the search bug.",
            nextModel: { model: "fern", effort: "high" },
          },
          { id: "b", text: "Run the search tests.", revision: "v2" },
          { id: "c", text: "Summarize the diff." },
        ],
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const order = ["a", "b", "c"];
    await expect(canvas.getByText("Fern 2.1 · high")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Move up, 1" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Move down, 3" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Move down, 1" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "moveQueued", id: "a", order, beforeId: "c" }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Run next, 3" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "moveQueued", id: "c", order, beforeId: "a" }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Edit queued prompt, 2" }));
    const input = canvas.getByLabelText("Queued message");
    await userEvent.clear(input);
    await expect(canvas.getByText("Save edit")).toBeDisabled();
    await userEvent.type(input, "Revised");
    await userEvent.keyboard("{Escape}");
    await expect(input).toHaveValue("Revised");
    await expect(input).toHaveFocus();
    request.mockRejectedValueOnce(new Error("Disconnected"));
    await userEvent.click(canvas.getByText("Save edit"));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Disconnected");
    await expect(input).toHaveValue("Revised");
    await userEvent.click(canvas.getByText("Save edit"));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "editQueued", id: "b", revision: "v2", text: "Revised", links: [] }),
    );
    await expect(canvas.queryByLabelText("Queued message")).toBeNull();
    await expect(canvas.queryByText("Resume queue")).toBeNull();
  },
});
export const DelegatedQueue = meta.story({
  render: () => (
    <PromptQueue
      id={thread.id}
      chat={{
        ...chat,
        status: "starting",
        queue: [
          { id: "task", text: "Agent task", delegated: true },
          { id: "next", text: "Follow up" },
        ],
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /Review queued prompt 1,/ }));
    await expect(canvas.getByRole("button", { name: /Review queued prompt 1,/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(canvas.getByRole("button", { name: "Edit queued prompt, 1" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Move down, 1" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Run next, 2" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Move up, 2" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Remove queued prompt, 1" })).toBeEnabled();
  },
});
const queued = { id: "next", text: "Check the trail", revision: "first" };
function pausedQueue() {
  useChats.setState({
    chats: { demo: { ...chat, paused: true, queue: [queued], queueRevision: "reviewed" } },
  });
}
export const PausedQueue = meta.story({
  beforeEach: pausedQueue,
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(queued.text)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Queue message" })).toBeDisabled();
    await userEvent.click(canvas.getByText("Resume queue"));
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      threadCommand({ type: "resumeQueue", revision: "reviewed" }),
    );
  },
});
export const PhoneHandoffResume = meta.story({
  tags: ["phone"],
  beforeEach() {
    useChats.setState({
      threads: { demo: { ...thread, handoffPosition: 3 } },
      chats: { demo: { ...chat, paused: true, queue: [queued] } },
    });
  },
  render: () => <ResumeQueueButton threadId={thread.id} onClick={noop} />,
  play: async ({ canvas }) => {
    const resume = canvas.getByRole("button", { name: "Resume queue" });
    await expect(resume).not.toHaveAccessibleDescription();
    useChats.setState({
      chats: {
        demo: { ...chat, paused: true, queue: [queued], resumeHistoryRecipient: "Codex · Work" },
      },
    });
    const notice = "Resuming sends queued messages and conversation history to Codex · Work.";
    await expect(await canvas.findByText(notice)).toBeVisible();
    await expect(resume).toHaveAccessibleDescription(notice);
  },
});
export const StaleQueueEdit = meta.story({
  beforeEach: pausedQueue,
  play: async ({ canvas, userEvent, mount }) => {
    const other = createHost("studio", () => window.tuki);
    other.chats.setState(useChats.getState());
    await mount(<CurrentConversation />);
    await userEvent.click(canvas.getByLabelText("Edit queued prompt"));
    const input = canvas.getByLabelText("Queued message");
    await userEvent.type(input, " today");
    await mount(
      <HostContext value={other}>
        <CurrentConversation />
      </HostContext>,
    );
    await userEvent.click(await canvas.findByLabelText("Edit queued prompt"));
    const second = canvas.getByLabelText("Queued message");
    await expect(second).toHaveValue(queued.text);
    await userEvent.type(second, " somewhere else");
    other.lifetime.abort();
    await expect(await canvas.findByLabelText("Edit queued prompt")).toBeEnabled();
    const changed = { ...queued, text: "Review the map", revision: "replacement" };
    useChats.setState({ chats: { demo: { ...chat, paused: true, queue: [changed] } } });
    await mount(<CurrentConversation />);
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Copy your edit before closing.",
    );
    await expect(canvas.getByText(changed.text)).toBeVisible();
    const restored = canvas.getByLabelText("Queued message");
    await expect(restored).toHaveValue("Check the trail today");
    await expect(restored).toHaveFocus();
    await expect(canvas.getByText("Save edit")).toBeDisabled();
    await expect(canvas.getByText("Cancel edit")).toBeEnabled();
    await expect(canvas.getByText("Resume queue")).toBeDisabled();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const SavingQueueEdit = meta.story({
  beforeEach: pausedQueue,
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByLabelText("Edit queued prompt"));
    const input = canvas.getByLabelText("Queued message");
    await userEvent.type(input, " today");
    request.mockReturnValueOnce(new Promise<void>(() => {}));
    await userEvent.click(canvas.getByText("Save edit"));
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      threadCommand({
        type: "editQueued",
        id: queued.id,
        revision: queued.revision,
        text: "Check the trail today",
        links: [],
      }),
    );
    await expect(input).toBeDisabled();
    await expect(canvas.getByText("Save edit")).toBeDisabled();
    await expect(canvas.getByText("Cancel edit")).toBeDisabled();
  },
});

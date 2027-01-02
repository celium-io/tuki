import { expect, fn, within, waitFor } from "storybook/test";
import type { WorkspaceCommand } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { App } from "../app/App";
import { Chat } from "../app/WorkArea";
import {
  PanelTabs,
  SideMenu,
  SideChatActions,
  ThreadDetails,
  useSidePanel,
} from "../app/SidePanel";
import { Sidebar } from "../app/Sidebar";
import { Message } from "./Message";
import { useChats } from "./store";
import { setThreadAccounts, workProvider } from "../../.storybook/threadAccounts";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  entry,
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

export const InterruptedTurn = meta.story({
  render: () => (
    <Message
      entry={{
        ...entry,
        type: "notice",
        text: "The server stopped during this turn.",
        resumeId: "turn",
      }}
      onFile={noop}
      reuse={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const resume = { name: "Resume interrupted turn" };
    await expect(canvas.queryByRole("button", resume)).toBeNull();
    useChats.setState({ threads: { demo: { ...thread, resumeId: "turn" } } });
    await userEvent.click(await canvas.findByRole("button", resume));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "resumeInterrupted", resumeId: "turn" }),
    );
    useChats.setState({ threads: { demo: thread } });
    await waitFor(() => expect(canvas.queryByRole("button", resume)).toBeNull());
  },
});
export const ConversationArea = meta.story({
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("textbox", { name: "Message" })).toBeVisible();
    const earlier = { name: "Load earlier messages" };
    await expect(canvas.queryByRole("button", earlier)).toBeNull();
    useChats.setState({
      chats: { demo: { ...chat, historyStart: 1, entries: chat.entries.slice(1) } },
    });
    await userEvent.click(await canvas.findByRole("button", earlier));
    await expect(request).toHaveBeenCalledWith({
      type: "loadHistory",
      threadId: "demo",
      before: 1,
      all: false,
    });
    useChats.setState({ chats: { demo: chat } });
    await expect(await canvas.findByText("Review changes")).toBeVisible();
    await expect(canvas.queryByRole("button", earlier)).toBeNull();
    canvas.getByRole("textbox", { name: "Message" }).focus();
  },
});
export const EarlierMessagesPending = meta.story({
  beforeEach() {
    useChats.setState({ chats: { demo: { ...chat, historyStart: 100 } } });
  },
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    const load = await canvas.findByRole("button", { name: "Load earlier messages" });
    request.mockReturnValueOnce(new Promise<void>(() => {}));
    await userEvent.click(load);
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "loadHistory",
      threadId: "demo",
      before: 100,
      all: false,
    });
    await expect(load).toBeDisabled();
    await expect(canvas.getByText("Ready for review.")).toBeVisible();
  },
});
export const EarlierMessagesFailed = meta.story({
  beforeEach() {
    useChats.setState({ chats: { demo: { ...chat, historyStart: 100 } } });
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    const load = await canvas.findByRole("button", { name: "Load earlier messages" });
    request.mockRejectedValueOnce(new Error("Could not load earlier messages."));
    await userEvent.click(load);
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not load earlier messages.",
    );
    await expect(load).toBeEnabled();
    await expect(canvas.getByText("Ready for review.")).toBeVisible();
  },
});
export const EmptySideChat = meta.story({
  beforeEach() {
    const restore = replyDraft();
    useChats.setState({ threads: { demo: thread, side: sideThread } });
    return restore;
  },
  render: function EmptySide() {
    const panel = useSidePanel(thread.id);
    if (panel.active !== sideThread.id) return <SideMenu panel={panel} />;
    return (
      <Chat
        thread={{ ...thread, id: sideThread.id, sideChat: true }}
        chat={{ ...chat, entries: [] }}
        onFile={noop}
        onAgents={noop}
        sidePromptRef={panel.focusSidePrompt}
      />
    );
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Side chats" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: sideThread.title }),
    );
    await expect(await canvas.findByText("Started from the main conversation")).toBeVisible();
    await expect(canvas.queryByRole("heading", { name: "Side chat" })).toBeNull();
    await expect(canvas.getByRole("textbox", { name: "Side message" })).toHaveFocus();
    await expect(canvas.getByRole("button", { name: "Send message" })).toBeDisabled();
    await expect(canvasElement.querySelector(".welcome")).toBeNull();
    await expect(canvasElement.querySelector(".prompt-grass")).toBeNull();
  },
});
const editThread = fn();
export const BackgroundApproval = meta.story({
  render: () => <Sidebar onOpenProject={noop} onEdit={editThread} onPage={noop} onSearch={noop} />,
  play: async ({ canvas, userEvent }) => {
    const other = { ...thread, id: "other", title: "Other thread", busy: true, waiting: true };
    useChats.setState({ threads: { demo: thread, other } });
    const row = await canvas.findByRole("button", { name: /^Needs attention Other thread/ });
    await expect(row.querySelector(".needs-review")).toBeVisible();
    row.focus();
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Other thread" }));
    await expect(
      await within(document.body).findByRole("menuitem", { name: "Archive" }),
    ).toHaveAttribute("aria-disabled", "true");
    await expect(within(document.body).getByRole("menuitem", { name: "Settle" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(within(document.body).getByRole("menuitem", { name: "Snooze…" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.keyboard("{Escape}");
    useChats.setState({
      threads: { demo: thread, other: { ...other, waiting: false, busy: false } },
    });
    await waitFor(() => expect(row.querySelector(".needs-review")).toBeNull());
    row.focus();
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Other thread" }));
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Archive" }));
    await expect(editThread).toHaveBeenCalledWith({
      type: "archive",
      thread: expect.objectContaining({ id: "other", waiting: false, busy: false }),
    });
    await expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: { type: "setArchived", archived: true } }),
    );
  },
});
const sideThread = {
  ...thread,
  id: "side",
  title: "Test strategy",
  sideChat: true,
  parentId: thread.id,
};
function replyDraft() {
  const previous = sessionStorage.getItem("panelTabs");
  sessionStorage.removeItem("panelTabs");
  useChats.setState({
    threads: { demo: { ...thread, draft: "Keep my draft", handoffPosition: 4 } },
  });
  return () => {
    window.getSelection()?.removeAllRanges();
    if (previous === null) sessionStorage.removeItem("panelTabs");
    else sessionStorage.setItem("panelTabs", previous);
  };
}
function selectText(element: Element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}
async function selectReply(canvas: ReturnType<typeof within>) {
  const reply = await canvas.findByText("Ready for review.", { selector: ".message.agent p" });
  selectText(reply);
  await expect(await canvas.findByRole("button", { name: "Quote" })).toBeVisible();
  await expect(canvas.getByRole("button", { name: "Ask in side chat" })).toBeEnabled();
}
export const ReplySelection = meta.story({
  beforeEach: replyDraft,
  render: () => <App />,
  play: async ({ canvas }) => {
    await selectReply(canvas);
    selectText(canvas.getByText("Review changes", { selector: ".message.user .bubble" }));
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Quote" })).toBeNull());
    await expect(canvas.queryByRole("button", { name: "Ask in side chat" })).toBeNull();
    await selectReply(canvas);
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue("Keep my draft");
    await expect(setDraft).not.toHaveBeenCalled();
  },
});
export const QuoteReply = meta.story({
  beforeEach: replyDraft,
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    await selectReply(canvas);
    await userEvent.click(canvas.getByRole("button", { name: "Quote" }));
    const text = "Keep my draft\n\n> Ready for review.\n\n";
    await expect(setDraft).toHaveBeenCalledExactlyOnceWith(thread.id, text);
    const editor = canvas.getByRole("textbox", { name: "Message" });
    await expect(editor).toHaveValue(text);
    await waitFor(() => expect(editor).toHaveFocus());
    await expect(canvas.queryByRole("button", { name: "Quote" })).toBeNull();
    await expect(canvas.queryByRole("textbox", { name: "Side message" })).toBeNull();
  },
});
export const AskInSideChat = meta.story({
  beforeEach: replyDraft,
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    let release!: (id: string) => void;
    const reply = new Promise<string>((resolve) => (release = resolve));
    const open = fn(async (command: WorkspaceCommand) => {
      if (command.type !== "newSideChat") return;
      useChats.setState((state) => ({
        threads: {
          ...state.threads,
          side: { ...sideThread, title: "New thread", draft: command.draft, sessionId: undefined },
        },
        chats: { ...state.chats, side: { ...chat, status: "idle", entries: [], options: [] } },
      }));
      return reply;
    });
    Object.assign(window.tuki.remote, { request: open });
    await selectReply(canvas);
    await userEvent.click(canvas.getByRole("button", { name: "Ask in side chat" }));
    await expect(open).toHaveBeenCalledWith({
      type: "newSideChat",
      parentId: thread.id,
      handoffPosition: 4,
      draft: "> Ready for review.\n\n",
      command: null,
    });
    const main = canvas.getByRole("textbox", { name: "Message" });
    await userEvent.click(main);
    useChats.setState({ error: "Another operation failed." });
    release(sideThread.id);
    const show = await canvas.findByRole("button", { name: "Open side chat" });
    await expect(main).toHaveFocus();
    await expect(canvas.queryByRole("textbox", { name: "Side message" })).toBeNull();
    await expect(canvas.getByText("Another operation failed.")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    await userEvent.click(show);
    const editor = await canvas.findByRole("textbox", { name: "Side message" });
    await expect(editor).toHaveFocus();
    await expect(canvas.queryByRole("button", { name: "Open side chat" })).toBeNull();
    await expect(editor).toHaveValue("> Ready for review.\n\n");
    const parentModel = canvas.getByRole("button", { name: "Select model, Codex, Meadow 7.2" });
    const sideModel = canvas.getByRole("button", { name: "Select model, Codex" });
    await expect(parentModel).toHaveTextContent(/^Meadow 7\.2$/);
    await expect(sideModel).toHaveTextContent(/^Select model$/);
    await expect(parentModel.closest(".composer")).toContainElement(main);
    await expect(sideModel.closest(".composer")).toContainElement(editor);
    await expect(open).toHaveBeenCalledWith({ type: "watchThread", threadId: sideThread.id });
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue("Keep my draft");
    await expect(canvas.getByRole("button", { name: "Add to chat" })).toBeDisabled();
    await expect(canvas.queryByRole("button", { name: "Ask in side chat" })).toBeNull();
    await expect(setDraft).not.toHaveBeenCalled();
  },
});
function ChatPanelFixture() {
  const panel = useSidePanel(thread.id);
  const side = useChats((s) => s.chats.side);
  return (
    <div style={{ width: 440, height: "100%" }} className="side-view">
      <SideMenu panel={panel} />
      {panel.active && <PanelTabs panel={panel} />}
      {panel.active === "details" && <ThreadDetails panel={panel} />}
      {panel.active === "side" && side && (
        <>
          <SideChatActions thread={panel.threads.side!} parent={panel.threads.demo!} />
          <Chat
            sidePromptRef={panel.focusSidePrompt}
            thread={panel.threads.side!}
            chat={side}
            onAgents={noop}
            onFile={noop}
          />
        </>
      )}
    </div>
  );
}
export const SideChatTabs = meta.story({
  render: () => <ChatPanelFixture />,
  beforeEach() {
    const prior = sessionStorage.getItem("panelTabs");
    sessionStorage.setItem(
      "panelTabs",
      JSON.stringify({
        demo: { tabs: ["timeline"], active: "timeline" },
        other: { tabs: ["timeline", "files"], active: "files" },
      }),
    );
    return () => {
      if (prior === null) sessionStorage.removeItem("panelTabs");
      else sessionStorage.setItem("panelTabs", prior);
    };
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("tablist")).toBeNull();
    await waitFor(() =>
      expect(JSON.parse(sessionStorage.getItem("panelTabs")!)).toEqual({
        demo: { tabs: [] },
        other: { tabs: ["files"], active: "files" },
      }),
    );
    useChats.setState({
      threads: { demo: { ...thread, draftRevision: 2 }, side: sideThread },
      chats: { demo: chat, side: { ...chat, entries: [] } },
    });
    await userEvent.click(canvas.getByRole("button", { name: "Side chats" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Test strategy" }),
    );
    await expect(await canvas.findByRole("tab", { name: "Test strategy" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(canvas.getByText("Started from " + thread.title)).toBeVisible();
    await expect(canvas.queryByRole("heading", { name: "Side chat" })).toBeNull();
    const add = canvas.getByRole("button", { name: "Add to chat" });
    await expect(add).toBeDisabled();
    await userEvent.type(canvas.getByRole("textbox", { name: "Side message" }), "Hi");
    await expect(setDraft).toHaveBeenCalledWith("side", "Hi");
    useChats.setState((state) => ({
      threads: { ...state.threads, side: { ...state.threads.side!, answerRevision: "answer" } },
      chats: { demo: chat, side: chat },
    }));
    await waitFor(() => expect(add).toBeEnabled());
    await userEvent.click(add);
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "returnToParent",
        childId: "side",
        answerRevision: "answer",
        draftRevision: 2,
        reviewed: { draft: thread.draft, provider: thread.provider, files: [], attachmentIds: [] },
      }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Add tab" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: /Files.*(Ctrl Shift |⇧⌘)E/ }),
    );
    await expect(canvas.getByRole("tab", { name: "Files" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.click(canvas.getByRole("tab", { name: "Files" }));
    await userEvent.keyboard("{ArrowLeft}");
    await expect(canvas.getByRole("tab", { name: "Test strategy" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("tab", { name: "Files" })).toHaveFocus();
    await userEvent.keyboard("{Delete}");
    await expect(canvas.getByRole("tab", { name: "Test strategy" })).toHaveFocus();
    await expect(canvas.queryByRole("tab", { name: "Files" })).toBeNull();
    useChats.setState({
      threads: {
        demo: thread,
        side: sideThread,
        side2: { ...sideThread, id: "side2", draft: "Private notes" },
        literal: { ...sideThread, id: "literal", title: "#side Test strategy" },
      },
    });
    await expect(await canvas.findByRole("tab", { name: "##side Test strategy" })).toHaveFocus();
    await userEvent.click(canvas.getByRole("button", { name: "Add tab" }));
    const choices = within(await within(document.body).findByRole("menu"));
    for (const name of ["##side Test strategy", "#side2 Test strategy", "#side Test strategy"]) {
      await expect(choices.getByRole("menuitem", { name })).toHaveAttribute("title", name);
    }
    await userEvent.keyboard("{Escape}");
    useChats.setState({
      threads: {
        demo: {
          ...thread,
          parentId: "source",
          provider: "unavailable",
          githubLinks: [
            {
              repo: "example/project",
              kind: "pull",
              id: "12",
              title: "Fix search",
              revision: "r1",
              watching: true,
              status: "1 pending",
            },
            {
              repo: "example/project",
              kind: "issue",
              id: "7",
              title: "Search results",
              revision: "r2",
              watching: false,
              status: "closed",
            },
          ],
        },
        side: sideThread,
        source: { ...thread, id: "source", title: "Workflow" },
        child: { ...thread, id: "child", parentId: "demo", title: "Review tests" },
        other: { ...thread, id: "other", parentId: "source", title: "Other work" },
        archived: { ...sideThread, id: "archived", archived: true, title: "Old work" },
      },
    });
    await userEvent.click(canvas.getByRole("button", { name: "Add tab" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Thread details" }),
    );
    const details = within(await canvas.findByRole("region", { name: "Thread details" }));
    await expect(details.queryByRole("region", { name: "Activity" })).toBeNull();
    await expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "loadProfile" }),
    );
    await expect(details.getByRole("button", { name: /Fix search/ })).toHaveTextContent(
      "1 pending",
    );
    await expect(details.getByRole("button", { name: /Issue #7/ })).toBeEnabled();
    await expect(details.queryByText("Agent")).toBeNull();
    await expect(details.queryByText("Model")).toBeNull();
    await expect(details.queryByText("Other work")).toBeNull();
    await expect(details.queryByText("Old work")).toBeNull();
    await userEvent.click(details.getByRole("button", { name: /Workflow/ }));
    await expect(request).toHaveBeenCalledWith({
      type: "thread",
      threadId: "source",
      action: { type: "selectThread" },
    });
    await userEvent.click(details.getByRole("button", { name: /Review tests/ }));
    await expect(request).toHaveBeenCalledWith({
      type: "thread",
      threadId: "child",
      action: { type: "selectThread" },
    });
    await userEvent.click(details.getByRole("button", { name: "Test strategy" }));
    await expect(canvas.getByRole("tab", { name: "Test strategy" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Close Thread details tab" }));
    await userEvent.click(canvas.getByRole("button", { name: "Add tab" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: /Files.*(Ctrl Shift |⇧⌘)E/ }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Close Files tab" }));
    await expect(canvas.getByRole("textbox", { name: "Side message" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Open in main view" }));
    await expect(request).toHaveBeenCalledWith({
      type: "thread",
      threadId: "side",
      action: { type: "selectThread" },
    });
    await userEvent.click(canvas.getByRole("button", { name: "Close Test strategy tab" }));
    await expect(canvas.queryByRole("tablist")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Side chats" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Test strategy" }),
    );
    await expect(await canvas.findByRole("textbox", { name: "Side message" })).toBeVisible();
  },
});
export const AccountHeader = meta.story({
  render: () => <App />,
  play: async ({ canvas }) => {
    const label = { name: "Thread account" };
    await expect(await canvas.findByRole("button", { name: "Thread menu" })).toBeVisible();
    await expect(canvas.queryByRole("group", label)).toBeNull();
    setThreadAccounts();
    await expect(await canvas.findByRole("group", label)).toHaveTextContent("Personal");
    useChats.setState({ threads: { demo: { ...thread, provider: workProvider } } });
    await waitFor(() => expect(canvas.getByRole("group", label)).toHaveTextContent("Work"));
  },
});

export const NarrowAccountHeader = meta.story({
  beforeEach() {
    setThreadAccounts("Work on the coastal trail");
    useChats.setState({ threads: { demo: { ...thread, provider: workProvider } } });
  },
  render: () => (
    <div style={{ width: 500, height: 680 }}>
      <App />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Toggle sidebar" }));
    await expect(await canvas.findByRole("button", { name: "Tools" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Thread menu" })).toBeVisible();
    const label = canvas.getByRole("group", { name: "Thread account" });
    await expect(label).toHaveTextContent("Work on the coastal trail");
    await expect(label).toHaveAttribute("title", "Codex · Work on the coastal trail");
    const header = label.closest("header")!;
    await expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
  },
});

export const NarrowTools = meta.story({
  render: () => (
    <div style={{ width: 380, height: 680 }}>
      <App />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const sidebar = await canvas.findByRole("button", { name: "Toggle sidebar" });
    await userEvent.click(sidebar);
    const tools = await canvas.findByRole("button", { name: "Tools" });
    await expect(tools.getBoundingClientRect().height).toBeGreaterThanOrEqual(24);
    await userEvent.click(tools);
    const page = within(document.body);
    await expect(await page.findByRole("menuitem", { name: /Files/ })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /Browser/ })).toBeVisible();
  },
});

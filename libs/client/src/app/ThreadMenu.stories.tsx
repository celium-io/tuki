import { Close, Description, Root, Surface, Title, containKeys } from "../Dialog";
import { Modal } from "./Modal";
import { expect, fireEvent, fn, within, waitFor } from "storybook/test";
import { useState } from "react";
import preview from "../../.storybook/preview";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { OrganizationItems } from "./Sidebar";
import { App } from "./App";
import { RemoveProject } from "../projects/RemoveProject";
import { ProjectSnoozeDialog, ThreadDialog } from "./ThreadDialog";
import { useChats } from "../chat/store";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chat,
  noop,
  setDraft,
  request,
  threadCommand,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const CheckoutBranch = meta.story({
  beforeEach() {
    const workspace = "D:/checkouts/trails-spring";
    const project = { id: "trails", name: "Trails" };
    useChats.setState({
      projects: [thread.workspace, workspace],
      projectFolders: [
        { ...project, root: thread.workspace, kind: "external", primary: true },
        { ...project, root: workspace, kind: "worktree", primary: false },
      ],
      threads: { demo: { ...thread, workspace, worktreeBranch: "feature/routes" } },
    });
  },
  render: () => <App />,
  play: async ({ canvas }) => {
    const path = await canvas.findByRole("navigation", { name: "Thread path" });
    await expect(within(path).getByText("feature/routes")).toBeVisible();
    await expect(canvas.getAllByLabelText("Git worktree")).toHaveLength(2);
  },
});

const removal = (
  <RemoveProject
    project={{ id: "guide", root: "/projects/trails", title: "Trails", revision: "current" }}
    close={noop}
  />
);
export const RemoveFromList = meta.story({
  beforeEach() {
    useChats.setState({ resourceRevision: "current" });
  },
  render: () => removal,
  play: async ({ mount, userEvent }) => {
    function Review() {
      const [open, setOpen] = useState(false);
      const [pending, setPending] = useState(true);
      return (
        <>
          <button onClick={() => setOpen(true)}>Review removal</button>
          {open && (
            <Modal onDismiss={pending ? undefined : () => setOpen(false)}>
              <Title>Project actions</Title>
              <Description>Review project changes.</Description>
              <button onClick={() => setPending(false)} disabled={!pending}>
                Cancel operation
              </button>
            </Modal>
          )}
        </>
      );
    }
    const canvas = await mount(<Review />);
    const opener = canvas.getByRole("button", { name: "Review removal" });
    const ui = within(document.body);
    await userEvent.click(opener);
    const cancel = await ui.findByRole("button", { name: "Cancel operation" });
    await expect(cancel).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(cancel).toHaveFocus();
    await userEvent.click(cancel);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(opener).toHaveFocus());

    // Portal events still reach the project list unless the surface contains them.
    const shortcut = fn();
    await mount(
      <div onKeyDown={shortcut}>
        <Root defaultOpen>
          <Surface className="dialog" onKeyDown={containKeys}>
            <Title>Remove project?</Title>
            <Description>Remove Trails from the project list?</Description>
            <Close>Cancel</Close>
          </Surface>
        </Root>
      </div>,
    );
    const dialog = await ui.findByRole("dialog", { name: "Remove project?" });
    await expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await expect(shortcut).not.toHaveBeenCalled();

    await mount(removal);
    const modal = within(await ui.findByRole("dialog"));
    await expect(modal.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await expect(modal.getByText(/Files and worktrees stay/)).toBeVisible();
    await expect(modal.getByText(/Schedules and workflows stay paused/)).toBeVisible();
  },
});

export const SharedActions = meta.story({
  render: () => (
    <Menu.Root defaultOpen modal={false}>
      <Menu.Trigger>Thread actions</Menu.Trigger>
      <Menu.Content className="popup">
        <OrganizationItems thread={thread} onEdit={noop} />
      </Menu.Content>
    </Menu.Root>
  ),
  play: async () => {
    const menu = within(await within(document.body).findByRole("menu"));
    await expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Mark as unread",
      "Labels…",
      "Pin",
      "Settle",
      "Snooze…",
      "Archive",
      "Delete",
    ]);
    await expect(menu.getAllByRole("separator")).toHaveLength(2);
    await expect(menu.getByRole("menuitem", { name: "Labels…" })).toBeVisible();
  },
});

async function command(name: string) {
  const page = within(document.body);
  await fireEvent.change(await page.findByRole("combobox"), { target: { value: name } });
  return page.findByRole("option", { name });
}

const menuParent = {
  ...thread,
  id: "source",
  title: "Plan release",
  draft: "Keep this note",
  draftRevision: 3,
  sessionId: "planning",
};
function menuSubthread(working = false) {
  useChats.setState({
    threads: {
      source: menuParent,
      demo: { ...thread, parentId: menuParent.id, busy: working, answerRevision: "answer" },
    },
    chats: { demo: { ...chat, status: working ? "working" : "ready" } },
  });
}
const copyAnswer = "Copy last answer to parent draft";
export const ThreadMenu = meta.story({
  beforeEach() {
    menuSubthread();
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    const trigger = await canvas.findByRole("button", { name: "Thread menu" });
    const page = within(document.body);
    await userEvent.click(trigger);
    await expect(await page.findByRole("menu")).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "Message" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    await expect(page.queryByRole("menu")).toBeNull();
    await userEvent.keyboard("{Control>}k{/Control}");
    for (const name of [
      "New subthread",
      copyAnswer,
      "Disconnect agent",
      "Continue with Claude Code",
    ]) {
      await expect(await command(name)).not.toHaveAttribute("aria-disabled", "true");
    }
    await expect(await command("Session setup")).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    const popup = within(await page.findByRole("menu"));
    await expect(popup.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Rename thread",
      "Mark as unread",
      "Labels…",
      "Pin",
      "Settle",
      "Snooze…",
      "Archive",
      "Delete",
    ]);
    await userEvent.click(popup.getByRole("menuitem", { name: "Snooze…" }));
    const snooze = within(await page.findByRole("dialog"));
    const input = snooze.getByLabelText("Wake date and time");
    await expect(snooze.getByRole("button", { name: "In 1 hour" })).toHaveFocus();
    const date = "2099-04-04T11:00";
    await fireEvent.change(input, { target: { value: date } });
    let reject!: (reason: Error) => void;
    request.mockReturnValueOnce(
      new Promise<never>((_, fail) => {
        reject = fail;
      }),
    );
    await userEvent.click(snooze.getByRole("button", { name: "Snooze" }));
    await expect(snooze.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect(input).toBeDisabled();
    reject(new Error("Host offline"));
    await expect(await snooze.findByRole("alert")).toHaveTextContent(thread.title);
    await expect(input).toHaveValue(date);
    await userEvent.click(snooze.getByRole("button", { name: "Cancel" }));
    await userEvent.click(trigger);
    request.mockResolvedValueOnce(settlement);
    await userEvent.click(await page.findByRole("menuitem", { name: "Settle" }));
    let dialog = within(await page.findByRole("dialog"));
    await expect(await dialog.findByRole("button", { name: "Settle anyway" })).toBeEnabled();
    await expect(dialog.getByRole("link", { name: "example/trails#42" })).toHaveAttribute(
      "href",
      "https://github.com/example/trails/pull/42",
    );
    await expect(dialog.getByText("Confirm the trail markers")).toBeVisible();
    await expect(dialog.getByText(/2 commits outside/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Keep active" })).toHaveFocus();

    await userEvent.click(dialog.getByRole("button", { name: "Keep active" }));
    await expect(page.queryByRole("dialog")).toBeNull();
    await userEvent.click(trigger);
    request.mockRejectedValueOnce(new Error("Host offline"));
    await userEvent.click(await page.findByRole("menuitem", { name: "Settle" }));
    dialog = within(await page.findByRole("dialog"));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Host offline");
    await expect(dialog.getByRole("button", { name: "Settle" })).toBeDisabled();
    request.mockResolvedValueOnce({
      ...settlement,
      settlement: { ...settlement.settlement, unknown: true, pulls: [] },
    });
    const { threads } = useChats.getState();
    useChats.setState({
      threads: { ...threads, demo: { ...threads.demo!, worktreeBranch: "old-route" } },
    });
    await userEvent.click(dialog.getByRole("button", { name: "Check again" }));
    await expect(await dialog.findByText(/checks were unavailable/)).toBeVisible();
    await expect(dialog.getByText("trails")).toBeVisible();
    await expect(dialog.queryByText("old-route")).toBeNull();
    useChats.setState({ threads });
    request.mockRejectedValueOnce(new Error("Work changed"));
    await userEvent.click(dialog.getByRole("button", { name: "Settle anyway" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "setOrganization",
        undoId: expect.any(String),
        revision: "",
        review: "review",
        state: { type: "settled" },
      }),
    );
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Work changed");
    await expect(dialog.getByRole("button", { name: "Settle anyway" })).toBeDisabled();

    await userEvent.click(dialog.getByRole("button", { name: "Keep active" }));
    await userEvent.click(trigger);
    await expect(await page.findByRole("menuitem", { name: "Settle" })).toBeVisible();
    request.mockResolvedValueOnce(settlement);
  },
});
export const BusyThreadMenu = meta.story({
  beforeEach() {
    menuSubthread();
    useChats.setState({
      chats: { demo: { ...chat, status: "starting", preparing: true, entries: [] } },
    });
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    const page = within(document.body);
    for (const fromRow of [true, false]) {
      if (fromRow) {
        canvas.getByRole("button", { name: /^Review changes/ }).focus();
        await userEvent.keyboard("{Shift>}{F10}{/Shift}");
      } else await userEvent.click(await canvas.findByRole("button", { name: "Thread menu" }));
      const menu = within(await page.findByRole("menu"));
      for (const name of ["Settle", "Archive", "Delete"]) {
        await expect(menu.getByRole("menuitem", { name })).not.toHaveAttribute(
          "aria-disabled",
          "true",
        );
      }
      await userEvent.keyboard("{Escape}");
    }
    menuSubthread(true);
    useChats.setState({ chats: { demo: { ...chat, status: "ready" } } });
    canvas.getByRole("button", { name: /^Review changes/ }).focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await expect(await page.findByRole("menuitem", { name: "Settle" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Control>}k{/Control}");
    await expect(await command("Fork agent session")).toHaveAttribute("aria-disabled", "true");
    menuSubthread(true);
    for (const name of [
      copyAnswer,
      "Disconnect agent",
      "Fork agent session",
      "Browse agent sessions",
    ]) {
      await expect(await command(name)).toHaveAttribute("aria-disabled", "true");
    }
    await expect(await command("New subthread")).not.toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(await canvas.findByRole("button", { name: "Thread menu" }));
    const popup = within(await page.findByRole("menu"));
    for (const name of ["Archive", "Delete", "Settle"]) {
      await expect(popup.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
    }
    await expect(popup.getByText(/Wait for the turn to finish/)).toBeVisible();
    await expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ type: "thread" }));
  },
});
export const NewSubthread = meta.story({
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    const popup = within(document.body);
    await userEvent.keyboard("{Control>}k{/Control}");
    await fireEvent.change(await popup.findByRole("combobox"), { target: { value: copyAnswer } });
    await expect(await popup.findByText("No matching commands or threads")).toBeVisible();
    await expect(popup.queryByRole("option", { name: copyAnswer })).toBeNull();
    await userEvent.click(await command("New subthread"));
    await expect(request).toHaveBeenCalledWith({
      type: "newThread",
      root: thread.workspace,
      provider: thread.provider,
      draft: "",
      parentId: thread.id,
    });
    useChats.setState({
      selected: "new",
      threads: {
        demo: thread,
        new: {
          ...thread,
          id: "new",
          title: "New thread",
          parentId: thread.id,
          sessionId: undefined,
          canFork: false,
          canList: false,
        },
      },
      chats: { new: { ...chat, status: "idle", entries: [], options: [], cursors: [] } },
    });
    await expect(
      await canvas.findByRole("button", { name: "Open parent thread, Review changes" }),
    ).toBeVisible();
    await expect(
      within(canvas.getByRole("heading", { level: 1 })).queryByRole("button"),
    ).toBeNull();
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue("");
    await userEvent.click(canvas.getByRole("button", { name: "Thread menu" }));
    await expect(await popup.findByRole("menuitem", { name: "Previous thread" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Control>}k{/Control}");
    await expect(await command(copyAnswer)).toHaveAttribute("aria-disabled", "true");
    await expect(await command("Disconnect agent")).toHaveAttribute("aria-disabled", "true");
    await fireEvent.change(await popup.findByRole("combobox"), {
      target: { value: "Fork agent session" },
    });
    await expect(await popup.findByText("No matching commands or threads")).toBeVisible();
    await expect(popup.queryByRole("option", { name: "Fork agent session" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(canvas.getByRole("button", { name: "Thread menu" }));
  },
});
export const CopyToParent = meta.story({
  beforeEach() {
    menuSubthread();
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("Ready for review.")).toBeVisible();
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.click(await command(copyAnswer));
    await expect(request).toHaveBeenCalledWith({
      type: "thread",
      threadId: menuParent.id,
      action: {
        type: "returnToParent",
        childId: thread.id,
        answerRevision: "answer",
        draftRevision: 3,
        reviewed: {
          draft: menuParent.draft,
          provider: menuParent.provider,
          files: [],
          attachmentIds: [],
        },
      },
    });
    const draft = "Keep this note\n\nFrom Review changes\nReady for review.";
    useChats.setState((state) => ({
      selected: menuParent.id,
      threads: { ...state.threads, source: { ...menuParent, draft } },
      chats: { source: { ...chat, entries: [] } },
    }));
    await waitFor(() =>
      expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue(draft),
    );
    await expect(canvas.queryByRole("button", { name: /^Open parent thread/ })).toBeNull();
    await expect(setDraft).not.toHaveBeenCalled();
  },
});
export const DisconnectAgent = meta.story({
  beforeEach() {
    menuSubthread();
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByRole("button", { name: /^Select model, Codex, Meadow/ }),
    ).toBeVisible();
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.click(await command("Disconnect agent"));
    await expect(request).toHaveBeenCalledWith(threadCommand({ type: "disconnect" }));
    useChats.setState({ chats: { demo: { ...chat, status: "idle", options: [], cursors: [] } } });
    await expect(
      await canvas.findByRole("button", { name: "Select model, Codex" }),
    ).toHaveTextContent("Select model");
    await expect(canvas.getByText("Ready for review.")).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Open parent thread, Plan release" }),
    ).toBeVisible();
    await expect(within(document.body).queryByRole("menu")).toBeNull();
  },
});
export const RenameThread = meta.story({
  render: () => <ThreadDialog selection={{ thread, type: "rename" }} close={noop} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    const input = await ui.findByRole("textbox", { name: "Thread title" });
    const save = ui.getByRole("button", { name: "Save" });
    await expect(input).toHaveValue(thread.title);
    await userEvent.clear(input);
    await expect(save).toBeDisabled();
    await userEvent.type(input, "  Project review  ");
    const updated = { ...thread, title: "Map review" };
    useChats.setState({ threads: { [thread.id]: updated } });
    await expect(await ui.findByRole("alert")).toHaveTextContent(updated.title);
    await expect(input).toHaveValue("  Project review  ");
    await expect(save).toBeDisabled();
    await userEvent.click(ui.getByRole("button", { name: "Keep editing" }));
    await expect(input).toHaveFocus();
    await userEvent.click(save);
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "renameThread",
        expectedTitle: updated.title,
        newTitle: "Project review",
      }),
    );
  },
});
const emptyImpact = {
  review: "original",
  tasks: 0,
  unfinished: 0,
  remoteTasks: 0,
  subthreads: 0,
  checkout: null,
};

const settlement = {
  ...emptyImpact,
  tasks: 1,
  unfinished: 1,
  settlement: {
    revision: "review",
    needsReview: true,
    unknown: false,
    tasks: [{ threadId: "demo", title: "Confirm the trail markers" }],
    pulls: [{ repo: "example/trails", id: "42", title: "Add trail map", open: true, base: "main" }],
    repositories: [{ threadId: "demo", dirty: true, ahead: 2, target: "origin/main" }],
  },
};

export const DeleteThread = meta.story({
  render: () => <ThreadDialog selection={{ thread, type: "delete" }} close={noop} />,
  play: async ({ mount, userEvent }) => {
    const ui = within(document.body);
    const open = (key: string) =>
      mount(<ThreadDialog key={key} selection={{ thread, type: "delete" }} close={noop} />);
    request.mockResolvedValueOnce({ ...emptyImpact, remoteTasks: 1 });
    await open("busy");
    await expect(await ui.findByRole("dialog")).toHaveTextContent(thread.title);
    await expect(await ui.findByText(/Wait for remote work/)).toBeVisible();
    const remove = () => ui.getByRole("button", { name: "Delete" });
    await expect(remove()).toBeDisabled();
    request.mockResolvedValueOnce({ ...emptyImpact, review: "finished" });
    useChats.setState({ taskGraphRevision: "finished" });
    await ui.findByText(/Close and review/);
    await expect(remove()).toBeDisabled();
    await userEvent.click(ui.getByRole("button", { name: "Cancel" }));
    request.mockResolvedValueOnce(emptyImpact);
    await open("fresh");
    await waitFor(() => expect(remove()).toBeEnabled());
    const command = threadCommand({ type: "deleteThread", review: "original" });
    await expect(request).not.toHaveBeenCalledWith(command);
    await userEvent.click(remove());
    await expect(request).toHaveBeenCalledWith(command);
    request.mockResolvedValueOnce(emptyImpact);
    await open("another");
    await waitFor(() => expect(remove()).toBeEnabled());
    remove().focus();
  },
});

export const UnfinishedTasks = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({ ...emptyImpact, tasks: 5, unfinished: 2, subthreads: 1 });
  },
  render: () => <ThreadDialog selection={{ thread, type: "delete" }} close={noop} />,
  play: async () => {
    const dialog = await within(document.body).findByRole("dialog");
    await within(dialog).findByText(/2 unfinished/);
    await expect(within(dialog).getByRole("button", { name: "Delete" })).toBeDisabled();
  },
});
export const DeleteSharedBoard = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({ ...emptyImpact, boardReaders: 2 });
  },
  render: () => <ThreadDialog selection={{ thread, type: "delete" }} close={noop} />,
  play: async () => {
    const dialog = await within(document.body).findByRole("dialog");
    await expect(await within(dialog).findByText(/shared whiteboard is deleted/)).toHaveTextContent(
      "2 linked threads lose access to it.",
    );
    await expect(within(dialog).getByRole("button", { name: "Delete" })).toBeEnabled();
  },
});
export const ArchiveSharedBoard = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({ ...emptyImpact, boardReaders: 1 });
  },
  render: () => <ThreadDialog selection={{ thread, type: "archive" }} close={noop} />,
  play: async () => {
    const dialog = await within(document.body).findByRole("dialog");
    await expect(await within(dialog).findByText(/1 linked thread loses access/)).toHaveTextContent(
      "until you restore this thread",
    );
    await expect(within(dialog).getByRole("button", { name: "Archive" })).toBeEnabled();
  },
});
export const KeepCheckout = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({ ...emptyImpact, checkout: { dirty: true } });
  },
  render: () => <ThreadDialog selection={{ thread, type: "delete" }} close={noop} />,
  play: async () => {
    await expect(await within(document.body).findByText(/uncommitted changes/)).toBeVisible();
  },
});
export const ArchiveTasks = meta.story({
  render: () => <ThreadDialog selection={{ thread, type: "archive" }} close={noop} />,
  play: async ({ mount }) => {
    const open = (key: string) =>
      mount(<ThreadDialog key={key} selection={{ thread, type: "archive" }} close={noop} />);
    request.mockResolvedValueOnce({ ...emptyImpact, remoteTasks: 1 });
    await open("remote");
    const ui = within(document.body);
    await ui.findByText(/Archiving leaves remote work running/);
    const archive = () => ui.getByRole("button", { name: "Archive" });
    await expect(archive()).toBeEnabled();
    const changed = { ...emptyImpact, tasks: 3, unfinished: 1, review: "changed" };
    request.mockResolvedValueOnce(changed);
    useChats.setState({ taskGraphRevision: "local-tasks" });
    await ui.findByText(/Close and review/);
    await expect(archive()).toBeDisabled();
    request.mockResolvedValueOnce(changed);
    await open("fresh");
    await ui.findByText(/Unfinished tasks stay/);
    await expect(archive()).toBeEnabled();
  },
});

export const SnoozeProject = meta.story({
  beforeEach() {
    useChats.setState({
      resourceRevision: "current",
      projectFolders: [
        { id: "trails", primary: true, name: "Trails", kind: "external", root: thread.workspace },
      ],
    });
  },
  render: () => (
    <ProjectSnoozeDialog
      project={{ id: "trails", title: "Trails", revision: "current" }}
      close={noop}
    />
  ),
  play: async () => {
    const dialog = within(
      await within(document.body).findByRole("dialog", { name: "Snooze project" }),
    );
    await expect(dialog.getByRole("button", { name: "Until I wake it" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Snooze" })).toBeDisabled();
    await expect(dialog.getByLabelText("Wake date and time")).toBeVisible();
  },
});

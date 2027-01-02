import { recoverable } from "../host/recovery";
import { Suspense } from "react";
import { expect, fn, spyOn, within, waitFor } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import { workspaceCapabilities } from "../platform/platform";
import { UpdateButton, UpdateSettings } from "./DesktopUpdates";
import { App } from "./App";
import { BookmarkPage, BookmarkPicker } from "./Bookmarks";
import { useBookmarks } from "./useBookmarks";
import type { BookmarkHost } from "../platform/bookmarks";
import { WorkspaceAccess } from "./WorkspaceAlerts";
import { fileSessions } from "../workspace/fileTabs";
import { useChats, type Conversation } from "../chat/store";
import {
  setupWorkspace,
  workspaceFrame,
  root,
  thread,
  entry,
  chat,
  request,
} from "../../.storybook/workspace";
import { setInstalled } from "../agents/agents";
import { browser } from "../browser/client";
import { localHost } from "../host/host";
import { useFormDiscard } from "../host/editorDrafts";
import { ViewerEdits } from "../host/HostSwitcher";
import { RecoveredDrafts } from "../host/UnsavedEdits";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

const updateRun = fn(async (_action: string, _version?: string) => {});

function SettingsForm() {
  const guard = useFormDiscard();
  return (
    <>
      <form {...guard.form}>
        <input aria-label="Project name" name="name" />
      </form>
      <ViewerEdits />
      <UpdateSettings updates={window.tuki.updates!} />
    </>
  );
}

const site = { id: "demo", name: "Weather", url: "https://weather.example.com/", pinned: true };
const bookmarks: BookmarkHost = {
  layout: async () => {},
  action: fn(async () => {}),
  watch(listener) {
    listener({
      id: site.id,
      origin: new URL(site.url).origin,
      selected: 1,
      tabs: [
        { key: 1, title: "Weather" },
        { key: 2, title: "Next week" },
      ],
      loading: false,
      warning: "Site unavailable",
    });
    return () => {};
  },
};
function BookmarkMenu() {
  const model = useBookmarks(
    bookmarks,
    false,
    () => {},
    () => {},
  );
  return <BookmarkPicker model={{ ...model, menu: { ...model.menu!, items: [site] } }} />;
}

export const Application = meta.story({
  beforeEach: () => {
    updateRun.mockClear();
    window.tuki.updates = {
      watch(listener) {
        listener({
          current: "0.1.0-nightly.20261001.1",
          chromium: "156.0.8078.159",
          version: "0.1.0-nightly.20261002.2",
          automatic: true,
          supported: true,
          status: "ready",
        });
        return () => {};
      },
      run: updateRun,
    };
  },
  render: () => <App />,
  play: async ({ mount, userEvent }) => {
    await mount(<BookmarkMenu />);
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole("button", { name: "Remove Weather" }));
    await expect(dialog.getByRole("dialog")).toHaveTextContent("clears the saved session");
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect(bookmarks.action).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Add bookmark" }));
    await userEvent.type(dialog.getByLabelText("Website address"), "file:///notes");
    await userEvent.click(dialog.getByRole("button", { name: "Save and open" }));
    await expect(dialog.getByRole("alert")).toHaveTextContent("Enter a web address");
    const controls = await mount(
      <BookmarkPage
        host={bookmarks}
        sidebar={null}
        onChat={() => {}}
        item={site}
        cacheIcon={() => {}}
      />,
    );
    await expect(await controls.findByRole("alert")).toHaveTextContent("Site unavailable");
    await userEvent.click(controls.getByRole("tab", { name: "Next week" }));
    await expect(bookmarks.action).toHaveBeenCalledWith(site.id, "select", 2);
    await userEvent.click(controls.getByRole("button", { name: "Close Next week tab" }));
    await expect(bookmarks.action).toHaveBeenCalledWith(site.id, "close", 2);
    let attempts = 0;
    const Panel = recoverable(async () => {
      if (++attempts === 1) throw new Error("private detail");
      return { default: () => <p>Panel loaded</p> };
    });
    const failed = await mount(
      <Suspense fallback="Loading">
        <Panel />
      </Suspense>,
    );
    const warning = await failed.findByRole("alert");
    await expect(warning).toHaveTextContent("Check your connection");
    await expect(warning).not.toHaveTextContent("private detail");
    await expect(failed.getByRole("button", { name: "Reload" })).toBeVisible();
    await userEvent.click(failed.getByRole("button", { name: "Retry" }));
    await expect(await failed.findByText("Panel loaded")).toBeVisible();
    await expect(attempts).toBe(2);
    const settings = await mount(<SettingsForm />);
    await expect(
      await settings.findByText("Chromium 156.0.8078.159 updates with Tuki."),
    ).toBeVisible();
    const name = settings.getByRole("textbox", { name: "Project name" });
    await userEvent.type(name, "Trail map");
    await expect(settings.queryByRole("button", { name: "Unsaved edits" })).toBeNull();
    await userEvent.click(await settings.findByRole("button", { name: "Restart to update" }));
    await expect(settings.getByRole("alert")).toHaveTextContent(
      "Save or discard your edits before restarting. For task titles, review comments and commit messages",
    );
    await expect(updateRun).not.toHaveBeenCalledWith("restart", "0.1.0-nightly.20261002.2");
    await userEvent.clear(name);
    const manual: NonNullable<typeof window.tuki.updates> = {
      watch(listener) {
        listener({
          current: "0.1.0-nightly.20261001.1",
          chromium: "156.0.8078.159",
          version: "0.1.0-nightly.20261002.2",
          automatic: false,
          supported: false,
          status: "manual",
        });
        return () => {};
      },
      run: updateRun,
    };
    const preview = await mount(
      <WorkspaceAccess>
        <UpdateButton updates={manual} />
        <UpdateSettings updates={manual} />
        <RecoveredDrafts />
      </WorkspaceAccess>,
    );
    await expect(await preview.findByRole("button", { name: "Update available" })).toBeVisible();
    await expect(preview.queryByRole("checkbox")).toBeNull();
    await userEvent.click(preview.getByRole("button", { name: "Download from GitHub" }));
    await expect(updateRun).toHaveBeenCalledWith("notes", "0.1.0-nightly.20261002.2");

    const dismiss = fn((id: string) => {
      useChats.setState((state) => ({
        recoveredDrafts: state.recoveredDrafts?.filter((copy) => copy.id !== id),
      }));
    });
    window.tuki.remote.dismissRecovered = dismiss;
    useChats.setState({
      recoveredDrafts: [
        { id: "map", threadId: thread.id, text: "Check the crossing" },
        { id: "bridge", threadId: "removed", text: "Check the crossing" },
      ],
    });
    const source = await preview.findByText(thread.title);
    await userEvent.click(source);
    const opened = within(source.closest("details")!);
    await expect(opened.getByText("Check the crossing")).toBeVisible();
    await userEvent.click(opened.getByRole("button", { name: /Discard local copy.*1 of 2/ }));
    await expect(dismiss).not.toHaveBeenCalled();
    await userEvent.click(
      await within(document.body).findByRole("button", { name: "Discard changes" }),
    );
    await checked(expect(dismiss.mock.calls).toEqual([["map"]]), {
      discardedCopies: dismiss.mock.calls,
    });
    const remaining = (await preview.findByText(/Source unavailable/)).closest("details");
    await checked(expect(remaining).toHaveProperty("open", false), {
      neighborOpen: remaining?.open,
    });

    useChats.setState({
      expiredDrafts: [
        { id: thread.id, title: thread.title, draft: "Review the trail map" },
        { id: "notes", title: "Trail notes", draft: "Check the bridge" },
      ],
    });
    const expired = { name: "This link has expired" };
    await expect(await preview.findByRole("heading", expired)).toBeVisible();
    await expect(preview.queryByRole("button", { name: "Update available" })).toBeNull();

    // Storybook keeps the interaction log from the last mount.
    const canvas = await mount(<App />);
    await expect(await canvas.findByRole("heading", expired)).toBeVisible();
    await userEvent.click(canvas.getByText(/Source unavailable/));
    const copy = canvas.getByText("Check the crossing");
    await checked(expect(copy).toBeVisible(), { expiredCopy: copy.textContent });
    const hidden = canvas.queryByText("Ready for review.");
    await checked(expect(hidden).toBeNull(), { exposed: !!hidden });
    const main = canvas.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    const side = canvas.getByRole<HTMLTextAreaElement>("textbox", { name: "Trail notes" });
    await checked(expect(main).toHaveValue("Review the trail map"), { expiredMain: main.value });
    await checked(expect(side).toHaveValue("Check the bridge"), { expiredSide: side.value });
    await checked(expect(main).toHaveAttribute("readonly"), { mainLocked: main.readOnly });
    await checked(expect(side).toHaveAttribute("readonly"), { sideLocked: side.readOnly });
    useChats.setState({ expiredDrafts: undefined, recoveredDrafts: undefined });
    await expect(await canvas.findByText("Ready for review.")).toBeVisible();
    const expiredHeading = canvas.queryByRole("heading", expired);
    await checked(expect(expiredHeading).not.toBeInTheDocument(), {
      expiredAfterRestore: !!expiredHeading,
    });
    const update = await canvas.findByRole("button", { name: "Restart to update" });
    await expect(update.nextElementSibling).toBeNull();
    await userEvent.click(update);
    const details = within(
      await within(document.body).findByRole("dialog", { name: "Tuki updates" }),
    );
    await userEvent.click(details.getByRole("button", { name: "Restart to update" }));
    await expect(updateRun).toHaveBeenCalledWith("restart", "0.1.0-nightly.20261002.2");
    await userEvent.click(details.getByRole("button", { name: "Dismiss" }));
    await expect(updateRun).toHaveBeenCalledWith("dismiss", "0.1.0-nightly.20261002.2");
    delete window.tuki.updates;
    const status = spyOn(browser, "startup").mockReturnValue("Downloading browser… 5 of 126 MiB");
    useChats.setState({ hostWarning: { kind: "web", message: "Preparing workspace" } });
    await expect(await canvas.findByText("Preparing workspace")).toBeVisible();
    await expect(await canvas.findByText("Downloading browser… 5 of 126 MiB")).toHaveAttribute(
      "role",
      "status",
    );
    status.mockRestore();
    useChats.setState({
      hostWarning: { kind: "phone", reason: "invalidOrigin", message: "Check the HTTPS address." },
    });
    await expect(await canvas.findByRole("link", { name: "Clients" })).toHaveAttribute(
      "href",
      "#settings/devices",
    );
    await expect(canvas.queryByText("Check the HTTPS address.")).toBeNull();
    useChats.setState({
      backupWarning: { kind: "backup", reason: "folder", message: "Check folder permissions." },
    });
    await expect(await canvas.findByText("2 warnings")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss both warnings" }));
    await expect(canvas.queryByText("2 warnings")).toBeNull();
    await expect(useChats.getState().hostWarning?.acknowledged).toBe(true);
    await expect(useChats.getState().backupWarning?.acknowledged).toBe(true);
    useChats.setState({ backupWarning: undefined });
    useChats.setState({ hostWarning: undefined });
    await waitFor(() => expect(canvas.queryByRole("link", { name: "Clients" })).toBeNull());
    await waitFor(() => expect(canvas.queryByText(/Downloading browser/)).toBeNull());
    setInstalled(localHost, [], []);
    window.tuki.agents.detect = async () => [
      { id: "codex", name: "Codex", cli: true, adapter: true },
    ];
    const enable = fn(async () => []);
    window.tuki.agents.useDetected = enable;
    useChats.setState({ threads: { demo: { ...thread, draft: "Keep this draft" } } });
    const input = canvas.getByRole("textbox", { name: "Message" });
    await userEvent.click(input);
    await userEvent.keyboard("{Enter}");
    await expect(await canvas.findByText(/Message not sent/)).toBeVisible();
    await userEvent.click(await canvas.findByRole("button", { name: "Use Codex" }));
    await expect(enable).toHaveBeenCalledOnce();
    await expect(input).toHaveValue("Keep this draft");
    setInstalled(localHost, [], ["claude", "codex"]);
    const title = fn(() => "Project notes");
    const updated = fn(() => thread.updated - 1);
    const parent = fn(() => undefined);
    const other = {
      ...thread,
      id: "notes",
      get updated() {
        return updated();
      },
      get parentId() {
        return parent();
      },
      get title() {
        return title();
      },
    };
    useChats.setState({ threads: { demo: thread, notes: other } });
    await expect(await canvas.findByText("Project notes")).toBeVisible();
    const selected = canvas.getByRole("button", { current: "page", name: /Review changes/ });
    const neighbor = canvas.getByRole("button", { name: /^Project notes\b/ });
    await expect(canvas.getByRole("button", { name: "Actions for Project notes" })).toBeEnabled();
    await expect(getComputedStyle(selected).fontWeight).toBe(getComputedStyle(neighbor).fontWeight);
    await expect(updated).toHaveBeenCalled();
    await expect(parent).toHaveBeenCalled();
    updated.mockClear();
    parent.mockClear();
    title.mockClear();
    const message = canvas.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    await userEvent.type(message, "Dr");
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          entries: [
            ...chat.entries,
            { ...entry, position: 3, type: "agent", text: "More output." },
          ],
        },
      },
    });
    await expect(await canvas.findByText("More output.")).toBeVisible();
    await userEvent.type(message, "aft");
    await checked(expect(message).toHaveValue("Draft"), { draft: message.value });
    await checked(expect(title).not.toHaveBeenCalled(), { titleReads: title.mock.calls.length });
    await checked(expect(updated).not.toHaveBeenCalled(), {
      timestampReads: updated.mock.calls.length,
    });
    await checked(expect(parent).not.toHaveBeenCalled(), { parentReads: parent.mock.calls.length });
    const page = within(document.body);
    selected.focus();
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Review changes" }));
    request.mockResolvedValueOnce({
      tasks: 0,
      subthreads: 0,
      unfinished: 0,
      remoteTasks: 0,
      review: "original",
    });
    await userEvent.click(await page.findByRole("menuitem", { name: "Archive" }));
    const archive = within(await page.findByRole("dialog", { name: "Archive this thread?" }));
    const confirm = archive.getByRole<HTMLButtonElement>("button", { name: "Archive" });
    await waitFor(() => checked(expect(confirm).toBeEnabled(), { canArchive: !confirm.disabled }));
    useChats.setState({ threads: { demo: { ...thread, draft: "Later edit" }, notes: other } });
    await waitFor(() =>
      checked(expect(confirm).toBeDisabled(), { staleArchiveBlocked: confirm.disabled }),
    );
    await userEvent.click(archive.getByRole("button", { name: "Cancel" }));
    const replacement = canvas.getByRole("textbox", { name: "Message" });
    await expect(replacement).toHaveValue("Later edit");
    await userEvent.clear(replacement);
    await expect(replacement).toHaveValue("");
    useChats.setState({ chats: { demo: chat } });
    const menu = canvas.getByRole("button", { name: "Thread menu" });
    await userEvent.hover(menu);
    await expect(await page.findByRole("tooltip")).toHaveTextContent("Thread menu");
    await userEvent.unhover(menu);
    await expect(page.queryByRole("tooltip")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: /^Settings/ }));
    await expect(await canvas.findByRole("heading", { name: "General" })).toBeVisible();
    const providers = canvas.getByRole("button", { name: "Providers & accounts" });
    await userEvent.hover(providers);
    await expect(await page.findByRole("tooltip")).toHaveTextContent("Providers & accounts");
    await userEvent.keyboard("{Escape}");
    await expect(page.queryByRole("tooltip")).toBeNull();
    await expect(providers).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(await canvas.findByRole("textbox", { name: "Message" })).toBeVisible();
    await userEvent.click(neighbor);
    useChats.setState({ selected: "notes", chats: { demo: chat, notes: chat } });
    await expect(
      await canvas.findByRole("button", { current: "page", name: /Project notes/ }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes\b/ }));
    useChats.setState({
      selected: "demo",
      threads: { demo: thread, notes: { ...other, unread: true, pinned: true } },
    });
    await expect(
      await canvas.findByRole("button", { current: "page", name: /Review changes/ }),
    ).toBeVisible();
    request.mockClear();
    await userEvent.keyboard("{Control>}{Tab}");
    const recent = await page.findByRole("status", { name: "Recent threads" });
    await checked(expect(recent).toHaveTextContent("Project notes"), {
      previewed: recent.textContent?.includes("Project notes"),
    });
    await userEvent.keyboard("{Escape}{/Control}");
    await checked(expect(recent).toBeEmptyDOMElement(), { cancelled: recent.textContent });
    await checked(expect(request).not.toHaveBeenCalled(), { afterEscape: request.mock.calls });
    await expect(canvas.getByLabelText("Unread")).toBeVisible();
    const projects = within(canvas.getByRole("navigation", { name: "Projects" }));
    await expect(
      projects.getAllByRole("button", { name: /^(Project notes|Review changes)/ })[0],
    ).toHaveTextContent("Project notes");
    const composer = canvas.getByRole("textbox", { name: "Message" });
    await checked(expect(composer).toHaveFocus(), {
      composerFocused: document.activeElement === composer,
    });
    await userEvent.keyboard("{Control>}{Tab}");
    const reopened = page.getByRole("status", { name: "Recent threads" });
    await checked(expect(reopened).toHaveTextContent("Project notes"), {
      reopened: reopened.textContent?.includes("Project notes"),
    });
    useChats.setState({ threads: { demo: thread } });
    await waitFor(() =>
      checked(expect(reopened).toBeEmptyDOMElement(), { removed: reopened.textContent }),
    );
    await userEvent.keyboard("{/Control}");
    await checked(expect(request).not.toHaveBeenCalled(), { afterRemoval: request.mock.calls });
    useChats.setState({ threads: { demo: thread, notes: other } });
    await expect(await canvas.findByText("Project notes")).toBeVisible();
  },
});
const pairedHost = { origin: "https://workshop.example", forget: fn(async () => {}) };
function workspaceGrant() {
  // A previous story may have left a tool open, changing the available header width.
  sessionStorage.removeItem("panelTabs");
  useChats.setState({
    selected: "paired",
    chats: { paired: chat },
    threads: { paired: { ...thread, id: "paired" } },
  });
  window.tuki.capabilities = workspaceCapabilities;
  window.tuki.pairedHost = pairedHost;
  pairedHost.forget.mockReset();
}
export const FirstAgent = meta.story({
  beforeEach() {
    setInstalled(localHost, [], []);
    window.tuki.agents.detect = async () => [
      { id: "claude", name: "Claude Code", cli: true, adapter: false },
    ];
    window.tuki.agents.useDetected = async () => [];
    useChats.setState({ chats: { demo: { ...chat, entries: [], options: [], status: "idle" } } });
  },
  render: () => <App />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "Set up Claude Code" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Choose another agent" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: /Select model/ })).toBeNull();
    await expect(canvas.getByText(root)).toBeVisible();
  },
});

export const EditSummary = meta.story({
  beforeEach() {
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          entries: [
            { ...entry, type: "user", text: "Update the walking route" },
            {
              ...entry,
              position: 2,
              type: "agent",
              text: "Updated the route and trail notes.",
              editResult: { files: 2, incomplete: false, partial: false },
            },
          ],
        },
      },
    });
  },
  render: () => <App />,
  play: async ({ canvas }) => {
    const result = within(await canvas.findByRole("region", { name: "Work summary" }));
    await expect(await result.findByRole("button", { name: /Review changes/ })).toBeEnabled();
    await expect(result.getByRole("button", { name: "Open files" })).toBeEnabled();
    await expect(result.getByRole("button", { name: "Run project" })).toBeEnabled();
  },
});

export const PairedWorkspace = meta.story({
  beforeEach: workspaceGrant,
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("workshop.example")).toBeVisible();
    const picker = await canvas.findByLabelText("Model for next message");
    await expect(picker).toHaveDisplayValue("GPT-7.2 Meadow");
    const model = chat.options.find((option) => option.id === "model")!;
    const choices = model.choices.filter((choice) => choice.id !== model.value);
    useChats.setState({ chats: { paired: { ...chat, options: [{ ...model, choices }] } } });
    await waitFor(() => expect(picker).toHaveDisplayValue("meadow"));
    await expect(within(picker).getByRole("option", { name: "meadow" })).toBeDisabled();
    await expect(within(picker).getByRole("option", { name: "Fern 2.1" })).toBeEnabled();
    useChats.setState({ chats: { paired: chat } });
    await waitFor(() => expect(picker).toHaveDisplayValue("GPT-7.2 Meadow"));
    for (const name of ["Settings", "Terminal", "Browser", "Open project", "Project actions"])
      await expect(canvas.queryByRole("button", { name })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Disconnect this device" }));
    await userEvent.click(await within(document.body).findByRole("button", { name: "Cancel" }));
    await expect(pairedHost.forget).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Changes" }));
    await expect(await canvas.findByRole("button", { name: "Stage src/test.ts" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "GitHub" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Repository" })).toBeNull();
  },
});
const orchard = "D:/projects/orchard";
export const RestoreFileTab = meta.story({
  beforeEach() {
    workspaceGrant();
    const saved = fileSessions(localHost).get(root);
    fileSessions(localHost).set(root, {
      folder: "",
      filter: "",
      positions: new Map(),
      tabs: [{ path: "notes.txt" }],
      active: "notes.txt",
    });
    useChats.setState({
      chats: {
        paired: {
          ...chat,
          entries: [{ ...entry, type: "agent", text: "[Review route](route.md)" }],
        },
      },
    });
    return () => {
      if (saved) fileSessions(localHost).set(root, saved);
      else fileSessions(localHost).delete(root);
    };
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("link", { name: "Review route" }));
    const note = () => canvas.findByRole("button", { name: "File tab notes.txt" });
    await expect(await canvas.findByRole("button", { name: "File tab route.md" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(await note());
    await waitFor(async () => expect(await note()).toHaveAttribute("aria-pressed", "true"));
    const tools = () => canvas.getByRole("button", { name: "Tools" });
    const menu = within(document.body);
    await userEvent.click(tools());
    await expect(
      menu.queryByRole("menuitem", { name: /Terminal|Browser|Project actions/ }),
    ).toBeNull();
    await userEvent.click(await menu.findByRole("menuitem", { name: /Changes/ }));
    await expect(await canvas.findByRole("button", { name: "Stage src/test.ts" })).toBeEnabled();
    await userEvent.click(tools());
    await userEvent.click(await menu.findByRole("menuitem", { name: /Files/ }));
    await expect(await note()).toHaveAttribute("aria-pressed", "true");
  },
});
export const ProjectFileSwitch = meta.story({
  beforeEach() {
    workspaceGrant();
    const previous = fileSessions(localHost).get(root);
    const saved = fileSessions(localHost).get(orchard);
    fileSessions(localHost).set(orchard, {
      folder: "",
      filter: "",
      positions: new Map(),
      tabs: [{ path: "fruit.txt" }],
      active: "fruit.txt",
    });
    const linked: Conversation = {
      ...chat,
      entries: [{ ...entry, type: "agent", text: "[Review route](route.md)" }],
    };
    useChats.setState({ projects: [root, orchard], chats: { paired: linked } });
    return () => {
      if (previous) fileSessions(localHost).set(root, previous);
      else fileSessions(localHost).delete(root);
      if (saved) fileSessions(localHost).set(orchard, saved);
      else fileSessions(localHost).delete(orchard);
    };
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("link", { name: "Review route" }));
    await expect(await canvas.findByLabelText("File contents")).toBeVisible();
    const query = spyOn(window.tuki.workspace, "query").mockRejectedValue(
      new Error("File no longer exists."),
    );
    try {
      useChats.setState({
        threads: { paired: { ...thread, id: "paired", workspace: orchard } },
        chats: { paired: chat },
      });
      await expect(await canvas.findByRole("alert")).toHaveTextContent("File no longer exists.");
      await expect(query).toHaveBeenCalledExactlyOnceWith(
        orchard,
        { type: "document", path: "fruit.txt" },
        undefined,
      );
      await expect(canvas.queryByRole("button", { name: "File tab route.md" })).toBeNull();
      await expect(canvas.queryByRole("button", { name: "Edit file" })).toBeNull();
      await expect(canvas.getByRole("button", { name: "Refresh" })).toBeEnabled();
    } finally {
      query.mockRestore();
    }
  },
});
export const DisconnectWorkspace = meta.story({
  beforeEach() {
    workspaceGrant();
    window.tuki.capabilities = { ...workspaceCapabilities, terminal: true };
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("button", { name: "Terminal" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Disconnect this device" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(dialog.getByText(/workshop.example/)).toBeVisible();
    await expect(dialog.getByText(/permanently deletes private sketches/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Disconnect" })).toBeEnabled();
    // Move focus away from Cancel so its delayed tooltip doesn't cover the host.
    await userEvent.click(dialog.getByRole("heading"));
    await expect(within(document.body).queryByRole("tooltip")).toBeNull();
  },
});
export const DisconnectWorkspaceFailed = meta.story({
  beforeEach() {
    workspaceGrant();
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    let reject!: (error: Error) => void;
    pairedHost.forget.mockReturnValueOnce(
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
    );
    await userEvent.click(await canvas.findByRole("button", { name: "Disconnect this device" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
    await userEvent.keyboard("{Escape}");
    await expect(dialog.getByRole("status")).toHaveFocus();
    await expect(dialog.getByRole("button", { name: "Disconnecting…" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
    reject(new Error("Private network details"));
    const alert = await dialog.findByRole("alert");
    await expect(alert).toHaveFocus();
    await expect(alert).toHaveTextContent("Check Phone access on your computer.");
    await expect(dialog.getByRole("button", { name: "Try again" })).toBeEnabled();
    await expect(dialog.queryByText(/Private network/)).toBeNull();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(pairedHost.forget).toHaveBeenCalledOnce();
    await userEvent.click(dialog.getByRole("heading"));
    await expect(within(document.body).queryByRole("tooltip")).toBeNull();
  },
});

import { useSessionDialog } from "../app/dialogs";
import { SessionDialogs } from "../app/SessionDialogs";
import { expect, fireEvent, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { App } from "../app/App";
import { AgentSessions, SessionSetup } from "./SessionDialogs";
import { useChats, type Conversation } from "./store";
import type { Thread } from "../model/model";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chat,
  listing,
  noop,
  request,
  threadCommand,
  setup,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const SessionOptions = meta.story({
  render: () => <SessionSetup thread={setup} close={noop} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await expect(await ui.findByLabelText("Additional instructions")).toBeVisible();
    await expect(ui.queryByLabelText("Protocol")).toBeNull();
    await userEvent.click(ui.getByText("Save session setup"));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "setSetup",
        target: { provider: setup.provider, workspace: setup.workspace },
        setup: setup.setup,
      }),
    );
    const save = ui.getByRole("button", { name: "Save session setup" });
    await waitFor(() => expect(save).toBeEnabled());
    await document.fonts.ready;
    save.scrollIntoView({ block: "end" });
  },
});
export const PendingSessionSetup = meta.story({
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    const pending: Thread = {
      ...thread,
      sessionId: undefined,
      pendingSession: { type: "forkAt", sessionId: "previous", cursorId: "point" },
    };
    const ui = within(document.body);
    const item = { name: "Session setup" };
    const commands = async () => {
      await userEvent.keyboard("{Control>}k{/Control}");
      const input = await ui.findByRole("combobox");
      await fireEvent.change(input, { target: { value: item.name } });
      await expect(input).toHaveValue(item.name);
    };
    useChats.setState({
      threads: {
        demo: {
          ...thread,
          sessionId: undefined,
          agentFailure: {
            kind: "sessionSetup",
            text: "MCP server 1: This agent does not support MCP HTTP.",
          },
        },
      },
      chats: { demo: { ...chat, status: "idle", entries: [] } },
    });
    await userEvent.click(await canvas.findByRole("button", item));
    await expect(await ui.findByLabelText("Additional instructions")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(ui.queryByRole("dialog")).toBeNull());
    useChats.setState({
      threads: { demo: pending },
      chats: { demo: { ...chat, status: "idle", entries: [] } },
    });
    await commands();
    await expect(await ui.findByText("No matching commands or threads")).toBeVisible();
    await expect(ui.queryByRole("option", item)).toBeNull();
    await fireEvent.change(ui.getByRole("combobox"), { target: { value: "Agent account" } });
    await expect(await ui.findByRole("option", { name: "Agent account" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    useChats.setState({
      threads: {
        demo: {
          ...pending,
          setup: {
            instructions: "Keep the review notes.",
            replace: false,
            directories: ["D:/projects/closed"],
          },
        },
      },
    });
    await commands();
    await userEvent.click(await ui.findByRole("option", item));
    await expect(await ui.findByLabelText("Additional instructions")).toHaveValue(
      "Keep the review notes.",
    );
    await expect(ui.queryByText(/projects\/closed/)).toBeNull();
    await expect(ui.queryByRole("button", { name: "Preview agent settings" })).toBeNull();
    await expect(ui.getByRole("button", { name: "Save session setup" })).toBeEnabled();
  },
});
export const SavedSessions = meta.story({
  render: function Sessions() {
    const current = useChats((s) => s.chats[thread.id]?.listing);
    return <AgentSessions thread={thread} listing={current ?? listing} />;
  },
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    const row = await ui.findByRole("button", { name: /Saved thread/ });
    await expect(row).toHaveAttribute("title", "Load conversation");
    await expect(row).toHaveTextContent("D:/projects/shared");
    useChats.setState({ threads: { demo: { ...thread, sessionId: "saved" } } });
    await waitFor(() => expect(row).toHaveTextContent("Already in Tuki"));
    await expect(row).toHaveAttribute("title", "Open existing thread");
    await expect(ui.queryByRole("button", { name: "Delete" })).toBeNull();
    useChats.setState({ threads: { demo: thread } });
    await waitFor(() => expect(row).toHaveAttribute("title", "Load conversation"));
    await userEvent.click(ui.getByRole("button", { name: "Delete" }));
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(ui.getByRole("button", { name: "Cancel" }));
    await expect(ui.queryByText("Permanently delete from agent")).toBeNull();
    await userEvent.click(ui.getByRole("button", { name: "Delete" }));
    await expect(ui.getByText("Permanently delete from agent")).toBeVisible();
    useChats.setState({
      chats: { demo: { ...chat, listing: { ...listing, requestId: "fresh" } } },
    });
    await expect(await ui.findByRole("button", { name: "Delete" })).toBeVisible();
    await expect(ui.queryByText("Permanently delete from agent")).toBeNull();
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(ui.getByRole("button", { name: "Archive on agent" }));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({
        type: "archiveSession",
        listingId: "fresh",
        sessionId: "saved",
        archived: true,
      }),
    );
    const archived = {
      ...listing,
      requestId: "archived",
      sessions: listing.sessions.map((session) => ({ ...session, archived: true })),
    };
    useChats.setState({ chats: { demo: { ...chat, listing: archived } } });
    await userEvent.click(await ui.findByRole("button", { name: "Unarchive on agent" }));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({
        type: "archiveSession",
        listingId: "archived",
        sessionId: "saved",
        archived: false,
      }),
    );
    useChats.setState({
      chats: { demo: { ...chat, listing: { ...listing, requestId: "restored" } } },
    });
    await expect(await ui.findByRole("button", { name: "Archive on agent" })).toBeVisible();
    await userEvent.click(ui.getByRole("button", { name: "Delete" }));
    await expect(request).toHaveBeenCalledTimes(2);
    await userEvent.click(ui.getByRole("button", { name: "Permanently delete from agent" }));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({ type: "deleteSession", listingId: "restored", sessionId: "saved" }),
    );
    await expect(ui.queryByText("Permanently delete from agent")).toBeNull();
    await userEvent.click(ui.getByRole("button", { name: "Next page" }));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({ type: "listSessions", cursor: "next", listingId: "restored" }),
    );
  },
});
export const NoSavedSessions = meta.story({
  render: function EmptySessionPage() {
    const session = useSessionDialog(thread);
    return (
      <SessionDialogs
        session={session}
        thread={thread}
        chat={{ ...chat, listing: { ...listing, sessions: [], cursor: null } }}
        providerEnabled
      />
    );
  },
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await expect(await ui.findByText("No sessions on this page.")).toBeVisible();
    await expect(ui.queryByText("Next page")).toBeNull();
    await expect(ui.queryByText("Delete")).toBeNull();
    await userEvent.click(ui.getByRole("button", { name: "Close" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      threadCommand({ type: "closeListing", listingId: "page" }),
    );
  },
});
export const ReviewSessionDeletion = meta.story({
  render: () => <AgentSessions thread={thread} listing={listing} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await userEvent.click(await ui.findByRole("button", { name: "Delete" }));
    await expect(ui.getByRole("button", { name: /Saved thread/ })).toBeVisible();
    await expect(ui.getByText("Permanently delete from agent")).toBeEnabled();
    await expect(ui.getByText("Cancel")).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
  },
});
const details: Conversation["details"] = {
  type: "sessionDetails",
  sessionId: "saved",
  details: [
    "open",
    "Model = Meadow",
    "Skill /review",
    ...Array.from({ length: 100 }, (_, i) => "Command /task-" + i),
  ],
  background: ["Terminal build"],
  foreground: "requires_action",
};
const updatedAt = "2026-12-17T14:23:00.000Z";
const dated = { ...listing, sessions: listing.sessions.map((s) => ({ ...s, updatedAt })) };

export const SessionSummary = meta.story({
  beforeEach() {
    useChats.setState({ chats: { demo: { ...chat, details } } });
  },
  render: () => <AgentSessions thread={thread} listing={dated} />,
  play: async () => {
    const ui = within(document.body);
    await expect(await ui.findByText("100 commands")).toBeVisible();
    await expect(ui.getByText("Command /task-99")).not.toBeVisible();
    await expect(ui.getByText("1 skill")).toBeVisible();
    await expect(ui.getByText("Model = Meadow")).toBeVisible();
  },
});
export const SessionStatus = meta.story({
  render: function Status() {
    const current = useChats((s) => s.chats.demo?.listing);
    return <AgentSessions thread={thread} listing={current ?? listing} />;
  },
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await userEvent.click(await ui.findByRole("button", { name: "Details" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "inspectSession", sessionId: "saved", listingId: "page" }),
    );
    useChats.setState({ chats: { demo: { ...chat, details, listing: dated } } });
    await expect(await ui.findByText("Foreground / requires action")).toBeVisible();
    await expect(ui.getByText("Background / Terminal build")).toBeVisible();
    await expect(ui.getByText("Model = Meadow")).toBeVisible();
    const time = document.querySelector("time");
    await expect(time).toHaveAttribute("datetime", updatedAt);
    await expect(time?.textContent).toBe(
      new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(updatedAt),
      ),
    );
    const commands = ui.getByText("100 commands");
    await expect(ui.getByText("Command /task-99")).not.toBeVisible();
    await userEvent.click(commands);
    await expect(ui.getByText("Command /task-99")).toBeVisible();
    await userEvent.click(ui.getByText("1 skill"));
    await expect(ui.getByText("Skill /review")).toBeVisible();
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          details: {
            type: "sessionDetails",
            sessionId: "saved",
            details: ["saved"],
            background: [],
          },
        },
      },
    });
    await expect(await ui.findByText("saved")).toBeVisible();
    await expect(ui.queryByText(/Foreground|Terminal build/)).toBeNull();
  },
});
export const ListingOnly = meta.story({
  render: () => (
    <AgentSessions thread={thread} listing={{ ...listing, canLoad: false, canResume: false }} />
  ),
  play: async () => {
    await expect(
      await within(document.body).findByRole("button", { name: /Saved thread/ }),
    ).toBeDisabled();
    for (const name of ["Details", "Archive on agent", "Delete"]) {
      const button = within(document.body).getByRole("button", { name });
      await expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
    }
  },
});
export const ResumeWithoutReplay = meta.story({
  render: () => <AgentSessions thread={thread} listing={{ ...listing, canLoad: false }} />,
  play: async ({ userEvent }) => {
    const row = await within(document.body).findByRole("button", {
      name: /Saved thread.*Resume without history/,
    });
    await expect(row).toBeEnabled();
    await userEvent.click(row);
    await expect(request).toHaveBeenCalledTimes(1);
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "importSession", sessionId: "saved", listingId: "page" }),
    );
  },
});

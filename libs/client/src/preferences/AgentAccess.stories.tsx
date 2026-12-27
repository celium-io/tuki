import { expect, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { AgentAccess } from "./AgentAccess";
import { useChats } from "../chat/store";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chat,
  request,
  threadCommand,
} from "../../.storybook/workspace";

import "./preferences.css";
const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

function accessSettings() {
  return (
    <div className="prefs-body">
      <AgentAccess />
    </div>
  );
}
export const WorkspaceTools = meta.story({
  render: accessSettings,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("heading")).toBeNull();
    await expect(
      canvas.getByText(/agent may still ask for approval to start a task or wait/),
    ).toBeVisible();
    for (const name of ["Browser control", "Workspace tools"]) {
      const row = within(canvas.getByRole("group", { name }));
      await expect(row.getByRole("checkbox", { name: name + " for this session" })).toBeVisible();
      await expect(row.getByRole("checkbox", { name: name + " for new threads" })).toBeVisible();
    }
    await expect(canvas.getByLabelText("Workspace tools for this session")).toBeDisabled();
    await expect(canvas.getByLabelText("Workspace tools for new threads")).toBeChecked();
    await userEvent.click(canvas.getByLabelText("Browser control for new threads"));
    await expect(request).toHaveBeenCalledWith({
      type: "preferences",
      changes: { defaultBrowserAccess: false },
    });
    await userEvent.click(canvas.getByLabelText("Browser control for this session"));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "setBrowserAccess", enabled: true }),
    );
    useChats.setState({
      chats: { demo: { ...chat, workspaceTools: { revision: "current", enabled: false } } },
    });
    await userEvent.click(canvas.getByLabelText("Workspace tools for this session"));
    await expect(request).toHaveBeenCalledWith({
      type: "setWorkspaceTools",
      threadId: thread.id,
      revision: "current",
      enabled: true,
    });
  },
});
export const ArchivedAccess = meta.story({
  beforeEach() {
    useChats.setState({
      threads: { demo: { ...thread, archived: true } },
      chats: { demo: { ...chat, workspaceTools: { revision: "archived", enabled: false } } },
    });
  },
  render: accessSettings,
  play: async ({ canvas, userEvent }) => {
    for (const name of ["Browser control", "Workspace tools"]) {
      const session = canvas.getByLabelText(name + " for this session");
      await expect(session).toBeDisabled();
      await userEvent.click(session);
      await expect(session).not.toBeChecked();
      await expect(canvas.getByLabelText(name + " for new threads")).toBeEnabled();
    }
    await expect(request).not.toHaveBeenCalled();
  },
});
export const PendingWorkspaceTools = meta.story({
  beforeEach() {
    useChats.setState({
      chats: { demo: { ...chat, pendingWorkspaceTools: { revision: "pending", enabled: false } } },
    });
  },
  render: accessSettings,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(/only if the agent connects/)).toBeVisible();
    const grant = canvas.getByLabelText("Workspace tools for this session");
    await expect(grant).not.toBeChecked();
    await userEvent.click(grant);
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "setWorkspaceTools",
      threadId: thread.id,
      revision: "pending",
      enabled: true,
    });
    useChats.setState({
      chats: { demo: { ...chat, pendingWorkspaceTools: { revision: "confirmed", enabled: true } } },
    });
    await waitFor(() => expect(grant).toBeChecked());
    await expect(canvas.queryByText(/The agent is connected/)).toBeNull();
  },
});
export const RevokeWorkspaceTools = meta.story({
  beforeEach: () => {
    useChats.setState({
      chats: { demo: { ...chat, workspaceTools: { revision: "new", enabled: true } } },
    });
  },
  render: accessSettings,
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByLabelText("Workspace tools for this session");
    await expect(trigger).toBeChecked();
    await userEvent.click(trigger);
    await expect(request).toHaveBeenCalledWith({
      type: "setWorkspaceTools",
      threadId: thread.id,
      revision: "new",
      enabled: false,
    });
  },
});

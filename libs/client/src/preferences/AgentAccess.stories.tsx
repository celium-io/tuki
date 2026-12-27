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
export const ReviewIdleAgents = meta.story({
  render: accessSettings,
  play: async ({ canvas, userEvent }) => {
    const review = async () => {
      request.mockResolvedValueOnce({
        revision: "current",
        threads: [
          { id: "one", title: "Update trail notes", granted: true },
          { id: "two", title: "Check map labels", granted: false },
        ],
      });
      await userEvent.click(canvas.getByRole("button", { name: "Review idle agents" }));
      await expect(await canvas.findByText("Update trail notes")).toBeVisible();
      await expect(canvas.getByText(/Session access will end/)).toBeVisible();
    };
    await review();
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(request).toHaveBeenCalledTimes(1);
    let finish!: (result: unknown) => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const trigger = canvas.getByRole("button", { name: "Review idle agents" });
    await userEvent.click(trigger);
    await expect(trigger).toBeDisabled();
    finish({ revision: "empty", threads: [] });
    await expect(
      await canvas.findByText("No idle agents are available to disconnect."),
    ).toBeVisible();
    await review();
    request.mockRejectedValueOnce(new Error("The idle agents changed. Review them again."));
    await userEvent.click(canvas.getByRole("button", { name: "Disconnect idle agents" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("The idle agents changed.");
    await expect(canvas.queryByRole("button", { name: "Disconnect idle agents" })).toBeNull();
    await review();
    await userEvent.click(canvas.getByRole("button", { name: "Disconnect idle agents" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "disconnectIdleAgents",
      revision: "current",
    });
    await expect(await canvas.findByText("Disconnected 2 agents.")).toBeVisible();
    await review();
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

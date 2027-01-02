import { expect, fn, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { AgentMessageApproval } from "../workspace/AgentMessageApproval";
import { ProjectTaskApproval } from "../workspace/ProjectTaskApproval";
import { createHost, HostContext } from "../host/host";
import { AgentAccess, IdleAgents } from "./AgentAccess";
import { useChats } from "../chat/store";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chat,
  request,
  threadCommand,
} from "../../.storybook/workspace";

import { ThreadAccess } from "../app/SidePanel";
import { usePreferences } from "./store";
import "./preferences.css";
const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

function LiveAccess() {
  const target = useChats((s) => s.threads.demo);
  const session = useChats((s) => s.chats.demo);
  return (
    <div className="thread-details">
      <ThreadAccess thread={target!} chat={session!} />
      {session?.projectTaskRequest && (
        <div style={{ width: 340 }}>
          <ProjectTaskApproval threadId={thread.id} request={session.projectTaskRequest} />
        </div>
      )}
    </div>
  );
}

export const GlobalPermissions = meta.story({
  render: () => (
    <div className="prefs" style={{ display: "block" }}>
      <div className="prefs-body" style={{ maxWidth: 760 }}>
        <AgentAccess />
      </div>
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const row = canvas.getByRole("radiogroup", { name: "Agent messages" });
    const panel = row.closest<HTMLElement>(".prefs-body")!;
    panel.style.width = "340px";
    for (const field of panel.querySelectorAll("section"))
      await expect(field.scrollWidth).toBeLessThanOrEqual(field.clientWidth);
    panel.style.removeProperty("width");
    await expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    const selected = canvas.getByRole("radio", { name: "On request" });
    await expect(selected).toBeChecked();
    for (const [name, agentMessages] of [
      ["Off", "off"],
      ["Automatic", "automatic"],
    ] as const) {
      await userEvent.click(canvas.getByRole("radio", { name }));
      await expect(request).toHaveBeenLastCalledWith({
        type: "preferences",
        changes: { agentMessages },
      });
      await expect(selected).toBeChecked();
    }
    for (const [name, setting] of [
      ["Browser control", "defaultBrowserAccess"],
      ["Workspace tools", "defaultWorkspaceTools"],
    ] as const) {
      const toggle = canvas.getByRole("switch", { name: name + " for new threads" });
      await expect(toggle).toBeChecked();
      await userEvent.click(toggle);
      await expect(request).toHaveBeenLastCalledWith({
        type: "preferences",
        changes: { [setting]: false },
      });
      await expect(toggle).toBeChecked();
      usePreferences.setState({ [setting]: false });
      await waitFor(() => expect(toggle).not.toBeChecked());
    }
    useChats.setState({ selected: "", threads: {}, chats: {} });
    await expect(canvas.queryByLabelText(/for this session/)).toBeNull();
    await expect(canvas.getByLabelText("Browser control for new threads")).not.toBeChecked();
    await expect(
      canvas.getByRole("button", { name: "About agent messages" }),
    ).toHaveAccessibleDescription(/idle thread with an empty queue/);
    await expect(
      canvas.getByRole("button", { name: "About workspace tools" }),
    ).toHaveAccessibleDescription(/still need approval/);
    await expect(
      canvas.getByRole("button", { name: "About new thread permissions" }),
    ).toHaveAccessibleDescription(/Thread details/);
    usePreferences.setState({ defaultBrowserAccess: true, defaultWorkspaceTools: true });
    await waitFor(() =>
      expect(canvas.getByLabelText("Browser control for new threads")).toBeChecked(),
    );
  },
});
const head = "3ac9de72f58e30bb9ca25e37d7e125863c10302c";
export const WorkspaceTools = meta.story({
  beforeEach() {
    useChats.setState({
      projectFolders: [
        { id: "source", root: thread.workspace, name: "Shop", primary: true, kind: "external" },
        {
          id: "billing",
          root: "/projects/billing",
          name: "Billing",
          primary: true,
          kind: "external",
        },
      ],
    });

    const root = "/projects/billing";
    request.mockImplementation(async (command) => {
      const { type } = command as { type: string };
      if (type === "reviewProjectTask")
        return {
          reviewId: "review",
          repository: root + "/.git",
          root,
          base: { branch: "main", head, path: root },
          branch: "tuki/task-35160d954a51",
        };
      if (type === "setWorkspaceTools" || type === "declineProjectTask") {
        const session = useChats.getState().chats.demo!;
        const next = { ...session };
        if (type === "declineProjectTask") delete next.projectTaskRequest;
        else
          next.projectTaskRequest = {
            requestId: "request",
            title: "Review invoice validation",
            task: "Check how the invoice parser handles a missing currency code.",
            provider: "Orchard",
            model: "Meadow",
          };
        useChats.setState({ chats: { demo: next } });
      }
    });
    return () => {
      request.mockReset();
    };
  },
  render: () => <LiveAccess />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("heading", { name: "Agent access" })).toBeVisible();
    useChats.setState({ chats: { demo: { ...chat, suggestionFailed: true } } });
    await expect(await canvas.findByText(/last prompt suggestion failed/)).toBeVisible();
    await userEvent.click(canvas.getByText("More about workspace tools"));
    await expect(canvas.getByText(/Agents may also ask before starting a task/)).toBeVisible();
    for (const name of ["Browser control", "Workspace tools"]) {
      await expect(
        canvas.getByRole("checkbox", { name: name + " for this session" }),
      ).toBeVisible();
      await expect(canvas.queryByLabelText(name + " for new threads")).toBeNull();
    }
    await expect(canvas.getByLabelText("Workspace tools for this session")).toBeDisabled();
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
    await userEvent.click(canvas.getByRole("button", { name: "Review project task" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    const start = dialog.getByRole("button", { name: "Start task" });
    await expect(start).toBeDisabled();
    await expect(dialog.queryByRole("option", { name: /Shop/ })).toBeNull();
    await userEvent.selectOptions(dialog.getByLabelText("Destination project"), "billing");
    await expect(request).toHaveBeenLastCalledWith({
      type: "reviewProjectTask",
      threadId: thread.id,
      requestId: "request",
      projectId: "billing",
    });
    await expect(await dialog.findByText(head)).toBeVisible();
    await expect(start).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: "Decline" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "declineProjectTask",
      threadId: thread.id,
      requestId: "request",
    });
    await waitFor(() =>
      expect(canvas.queryByRole("button", { name: "Review project task" })).toBeNull(),
    );
  },
});
export const ReviewIdleAgents = meta.story({
  render: () => (
    <div className="prefs-body">
      <IdleAgents />
    </div>
  ),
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
const review = {
  requestId: "review",
  targetId: "report",
  title: "Search report",
  provider: "codex",
  message: "Can you check the revised search results?",
  attachments: ["results.txt (text/plain)"],
  outputSchema: null,
};
const linkedRequest = fn(async () => {
  throw new Error("Request expired.");
});
let linked: ReturnType<typeof createHost>;
export const MessageReview = meta.story({
  beforeEach() {
    const platform = { ...window.tuki, remote: { ...window.tuki.remote, request: linkedRequest } };
    linked = createHost("orchard", () => platform);
    linked.chats.setState(useChats.getState());
  },
  render: () => (
    <HostContext value={linked}>
      <AgentMessageApproval threadId={thread.id} request={review} />
    </HostContext>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review message" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(dialog.getByText(review.message)).toBeVisible();
    await expect(dialog.getByText(review.attachments[0]!)).toBeVisible();
    const send = dialog.getByRole("button", { name: "Send once" });
    linked.chats.setState({ disconnected: true });
    await waitFor(() => expect(send).toBeDisabled());
    await expect(dialog.getByRole("button", { name: "Decline" })).toBeDisabled();
    await expect(linkedRequest).not.toHaveBeenCalled();
    linked.chats.setState({ disconnected: false });
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    await expect(linkedRequest).toHaveBeenCalledExactlyOnceWith({
      type: "answerAgentMessage",
      threadId: thread.id,
      requestId: review.requestId,
      approve: true,
    });
    await expect(request).not.toHaveBeenCalled();
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Request expired.");
  },
});
export const DeclineMessage = meta.story({
  tags: ["phone"],
  render: () => <AgentMessageApproval threadId={thread.id} request={review} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review message" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(dialog.getByRole("button", { name: "Decline" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Send once" })).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const RejectedMessage = meta.story({
  render: () => <AgentMessageApproval threadId={thread.id} request={review} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review message" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(dialog.getByRole("button", { name: "Decline" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "answerAgentMessage",
      threadId: thread.id,
      requestId: review.requestId,
      approve: false,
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
  render: () => <LiveAccess />,
  play: async ({ canvas, userEvent }) => {
    for (const name of ["Browser control", "Workspace tools"]) {
      const session = canvas.getByLabelText(name + " for this session");
      await expect(session).toBeDisabled();
      await userEvent.click(session);
      await expect(session).not.toBeChecked();
      await expect(canvas.queryByLabelText(name + " for new threads")).toBeNull();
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
  render: () => <LiveAccess />,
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
    await expect(canvas.queryByText(/MCP/)).toBeNull();
  },
});
export const RevokeWorkspaceTools = meta.story({
  beforeEach: () => {
    useChats.setState({
      chats: { demo: { ...chat, workspaceTools: { revision: "new", enabled: true } } },
    });
  },
  render: () => <LiveAccess />,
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

import { expect, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { noop, setupWorkspace, thread, workspaceFrame } from "../../.storybook/workspace";
import { useChats } from "../chat/store";
import { RelativeTime } from "./RelativeTime";
import { Sidebar } from "./Sidebar";

const meta = preview.meta({
  title: "Workspace/Client",
  component: RelativeTime,
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const AgentTimestamp = meta.story({
  render: () => <Sidebar onOpenProject={noop} onEdit={noop} onPage={noop} onSearch={noop} />,
  play: async ({ canvasElement }) => {
    const iso = "2026-11-02T12:00:00.000Z";
    useChats.setState({ threads: { demo: { ...thread, running: false, agentUpdatedAt: iso } } });
    await waitFor(() =>
      expect(canvasElement.querySelector("time")).toHaveAttribute("datetime", iso),
    );
    useChats.setState({
      threads: {
        demo: {
          ...thread,
          hasLocalTurn: true,
          agentUpdatedAt: new Date(thread.updated - 60_000).toISOString(),
        },
      },
    });
    await waitFor(() =>
      expect(canvasElement.querySelector("time")).toHaveAttribute(
        "datetime",
        new Date(thread.updated).toISOString(),
      ),
    );
  },
});

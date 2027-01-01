import { expect, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { Chat } from "../app/WorkArea";
import { BackgroundWork, Elapsed, StopJob } from "./LiveWork";
import { Message } from "./Message";
import { useChats } from "./store";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chartAttachment,
  entry,
  child,
  chat,
  noop,
  request,
  threadCommand,
  transcript,
  workEntry,
} from "../../.storybook/workspace";

const job = (kind: "tool" | "terminal" | "subagent", position = 1) => ({
  run: kind + "-run",
  kind,
  position,
  startedAt: Date.now(),
  title: kind === "terminal" ? "npm test" : "Review changes",
  output: "",
  truncated: false,
  background: false,
  cancellable: true,
});

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const LiveAgentWork = meta.story({
  decorators: [transcript],
  play: async ({ canvas, userEvent, mount }) => {
    const terminal = job("terminal");
    await mount(
      <div className="job-line">
        <Elapsed start={Date.now() - 65000} />
        <StopJob threadId={thread.id} job={terminal} inline />
      </div>,
    );
    await expect(canvas.getByLabelText("Elapsed time")).toHaveTextContent(/^1:[0-5]\d$/);
    request.mockRejectedValueOnce(new Error("Command finished"));
    const stop = canvas.getByRole("button", { name: "Stop terminal" });
    await userEvent.click(stop);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Stop unconfirmed");
    await expect(stop).toBeEnabled();
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "stopWork", run: terminal.run }),
    );
    request.mockClear();

    await mount(
      <>
        <Message entry={{ ...workEntry, status: "pending", text: "" }} onFile={noop} reuse={noop} />
        <Message
          entry={{ ...workEntry, kind: "terminal", title: "echo Hello", text: "Hello" }}
          onFile={noop}
          reuse={noop}
        />
      </>,
    );
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          activity: [job("tool"), { ...job("terminal"), output: "Hello" }],
          liveWork: [
            ["root", "tool", "same"],
            ["root", "terminal", "same"],
          ],
        },
      },
    });
    await expect(canvas.getByRole("img", { name: "pending" })).toBeVisible();
    await expect(canvas.getByRole("img", { name: "in progress" })).toBeVisible();
    await userEvent.click(canvas.getByText("echo Hello"));
    await expect(await canvas.findByText("Hello")).toBeVisible();
    for (const kind of ["tool", "terminal"]) {
      const button = canvas.getByRole("button", { name: "Stop " + kind });
      await userEvent.click(button);
      await expect(button).toBeDisabled();
      await expect(button).toHaveTextContent("Stopping…");
      await expect(request).toHaveBeenCalledWith(
        threadCommand({ type: "stopWork", run: kind + "-run" }),
      );
    }
    useChats.setState({ chats: { demo: chat } });
    await waitFor(() => expect(canvas.queryAllByRole("button", { name: /^Stop/ })).toHaveLength(0));
  },
});
export const RestoredAgentWork = meta.story({
  decorators: [transcript],
  render: () => <Message entry={workEntry} onFile={noop} reuse={noop} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText(/Build/));
    await expect(await canvas.findByText("Built")).toBeVisible();
    await expect(canvas.queryByText("Stop tool")).toBeNull();
  },
});
export const ReusedSessionIds = meta.story({
  decorators: [transcript],
  beforeEach() {
    useChats.setState({
      threads: { demo: { ...thread, restoredThrough: 2 } },
      chats: {
        demo: {
          ...chat,
          activity: [job("tool", 3), job("subagent", 4)],
          liveWork: [["root", "tool", "same"]],
          liveChildren: ["worker"],
        },
      },
    });
  },
  render: () => (
    <>
      <section aria-label="Restored entries">
        <Message entry={workEntry} onFile={noop} reuse={noop} />
        <Message entry={{ ...child, position: 2 }} onFile={noop} reuse={noop} />
      </section>
      <section aria-label="Current entries">
        <Message entry={{ ...workEntry, position: 3 }} onFile={noop} reuse={noop} />
        <Message entry={{ ...child, position: 4 }} onFile={noop} reuse={noop} />
      </section>
    </>
  ),
  play: async ({ canvas, userEvent }) => {
    const restored = within(canvas.getByRole("region", { name: "Restored entries" }));
    await userEvent.click(restored.getByText(/Build/));
    await userEvent.click(restored.getByText(/Subagent/));
    await expect(await restored.findByText("Built")).toBeVisible();
    await expect(restored.getByText("Check the workspace")).toBeVisible();
    await expect(restored.queryByText("Stop tool")).toBeNull();
    await expect(restored.queryByText("Stop subagent")).toBeNull();

    const current = within(canvas.getByRole("region", { name: "Current entries" }));
    await userEvent.click(current.getByText(/Subagent/));
    await userEvent.click(current.getByRole("button", { name: "Stop tool" }));
    await userEvent.click(current.getByRole("button", { name: "Stop subagent" }));
    await expect(request).toHaveBeenCalledTimes(2);
    await expect(request).toHaveBeenNthCalledWith(
      1,
      threadCommand({ type: "stopWork", run: "tool-run" }),
    );
    await expect(request).toHaveBeenNthCalledWith(
      2,
      threadCommand({ type: "stopWork", run: "subagent-run" }),
    );
  },
});
export const UnknownSessionState = meta.story({
  render: () => (
    <Chat
      thread={thread}
      chat={{
        ...chat,
        status: "working",
        workState: { type: "workState", state: "unknown", background: [] },
      }}
      onFile={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/Waiting for the agent/)).toBeVisible();
    await expect(canvas.queryByText(/needs your attention/)).toBeNull();
  },
});
export const PreviewSessionState = meta.story({
  render: () => (
    <Chat
      thread={{
        ...thread,
        usage: { totalTokens: 70, models: [{ model: "small", usage: { totalTokens: 70 } }] },
      }}
      chat={{
        ...chat,
        workState: { type: "workState", state: "requires_action", background: ["Terminal same"] },
      }}
      onFile={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/needs your attention/)).toBeVisible();
    await expect(
      within(canvas.getByRole("region", { name: "Background work" })).getByText("Terminal same"),
    ).toBeVisible();
    await expect(canvas.queryByText(/session tokens/)).toBeNull();
  },
});
export const BackgroundAfterIdle = meta.story({
  play: async ({ canvas, userEvent, mount }) => {
    await mount(
      <BackgroundWork
        threadId={thread.id}
        jobs={[
          {
            ...job("terminal"),
            background: true,
            backgroundIndex: 0,
            cancellable: false,
            truncated: true,
            output: "Building\nTesting",
          },
        ]}
        labels={["Terminal tests", "Other work"]}
      />,
    );
    await expect(canvas.getByText("Other work")).toBeVisible();
    await expect(canvas.queryByText("Terminal tests")).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Stop npm test" })).toBeNull();
    await expect(canvas.getByText("Testing")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "npm test" }));
    await expect(canvas.getByText("Showing latest output")).toBeVisible();

    await mount(
      <Chat
        thread={thread}
        chat={{
          ...chat,
          canHandoff: false,
          activity: [
            {
              ...job("terminal"),
              background: true,
              backgroundIndex: 0,
              output: "✓ 128 tests passed",
            },
            {
              ...job("subagent", 2),
              background: true,
              backgroundIndex: 1,
              output: "Checking session handling",
            },
          ],
          workState: {
            type: "workState",
            state: "idle",
            background: ["Terminal tests", "Agent review"],
          },
        }}
        onFile={noop}
        onAgents={noop}
      />,
    );
    await expect(canvas.queryByText(/needs your attention/)).toBeNull();
    await expect(canvas.getByText("Background work (2)")).toBeVisible();
    await expect(canvas.getByText("Checking session handling")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "npm test" }));
    await expect(canvas.getByText("✓ 128 tests passed")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /^Select model,/ }));
    await expect(
      await within(document.body).findByRole("option", { name: "Claude Code" }),
    ).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    await expect(request).not.toHaveBeenCalled();
  },
});
export const ImageOnlySnapshot = meta.story({
  decorators: [transcript],
  render: () => (
    <Message
      entry={{
        ...entry,
        type: "agent",
        text: "",
        images: [
          {
            mimeType: "image/png",
            data: chartAttachment(),
          },
        ],
      }}
      onFile={noop}
      reuse={noop}
    />
  ),
  play: async ({ canvas }) => {
    const image = canvas.getByRole("img", { name: "Agent attachment" }) as HTMLImageElement;
    await waitFor(() => expect(image.naturalWidth).toBe(120));
    await expect(image).toBeVisible();
  },
});

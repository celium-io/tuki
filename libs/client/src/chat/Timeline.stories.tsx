import { expect, fn, waitFor } from "storybook/test";
import type { ProfileTurn, ThreadProfile, WorkspaceCommand } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { Activity, Timeline } from "./Timeline";
import { useChats, type Conversation } from "./store";
import "../app/side-panel.css";

const threadId = "routes";
const started = Date.parse("2026-11-14T09:44:00Z");
const command = {
  type: "tool",
  threadId,
  status: "completed",
  kind: "execute",
  detail: "",
} as const;
const chat: Conversation = {
  status: "ready",
  permissions: [],
  queue: [],
  images: [],
  options: [],
  commands: [],
  paused: false,
  browserAccess: false,
  entries: [
    { type: "user", threadId, position: 10, time: started, text: "Check route coverage" },
    { type: "thought", threadId, position: 11, time: started, text: "Checking routes" },
    { ...command, position: 12, time: started + 14000, id: "routes", title: "Run route tests" },
    { ...command, position: 13, time: started + 15000, id: "maps", title: "Run map tests" },
    { type: "agent", threadId, position: 14, time: started + 19000, text: "Tests finished." },
  ],
};
const turn: ProfileTurn = {
  id: "check",
  started,
  entry: 10,
  prompt: "Check route coverage",
  durationMs: 20000,
  queuedMs: 1400,
  betweenMs: 63000,
  active: false,
  rewound: false,
  flags: ["interrupted"],
  categories: [
    { category: "thinking", ms: 4000, count: 1 },
    { category: "approval", ms: 10000, count: 1 },
    { category: "execute", ms: 5000, count: 2, toolMs: 8000 },
    { category: "responding", ms: 1000, count: 1 },
  ],
};
const rewound: ProfileTurn = {
  ...turn,
  id: "removed",
  started: started - 100000,
  entry: 5,
  prompt: null,
  queuedMs: 0,
  betweenMs: 0,
  rewound: true,
  flags: ["interrupted"],
};
const page: ThreadProfile = {
  threadId,
  revision: 3,
  more: true,
  turns: [turn],
  totals: { workedMs: 10000, waitedMs: 10000, betweenMs: 63000, categories: turn.categories },
};
const request = fn(async (command: WorkspaceCommand): Promise<ThreadProfile> => {
  if (command.type !== "loadProfile") throw new Error("Unexpected command");
  if (!command.limit) return { ...page, turns: [] };
  if (command.beforeTurn || command.turn === rewound.id)
    return { ...page, more: false, turns: [rewound] };
  if (!command.turn) return page;
  return {
    ...page,
    more: false,
    toolTitles: { 12: "Run route tests", 13: "Run map tests" },
    turns: [
      {
        ...turn,
        spans: [
          { category: "thinking", offsetMs: 0, ms: 4000, entry: 11, status: null },
          { category: "approval", offsetMs: 4000, ms: 10000, entry: null, status: null },
          { category: "execute", offsetMs: 14000, ms: 5000, entry: 12, status: "completed" },
          { category: "execute", offsetMs: 15000, ms: 3000, entry: 13, status: "completed" },
          { category: "responding", offsetMs: 19000, ms: 1000, entry: 14, status: null },
        ],
      },
    ],
  };
});
const open = fn();
const onJump = fn();
const meta = preview.meta({
  title: "Workspace/Timeline",
  beforeEach() {
    const previous = window.tuki;
    const state = useChats.getState();
    request.mockReset();
    open.mockClear();
    onJump.mockClear();
    Object.assign(window, { tuki: { remote: { request } } });
    useChats.setState({ selected: threadId, chats: { [threadId]: chat } });
    return () => {
      Object.assign(window, { tuki: previous });
      useChats.setState(state, true);
    };
  },
  decorators: [
    (Story) => (
      <div className="side-view" style={{ width: 320, height: "100vh" }}>
        <Story />
      </div>
    ),
  ],
});

export const Summary = meta.story({
  render: () => (
    <div className="thread-details">
      <Activity threadId={threadId} open={open} />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("Waited on you")).toBeVisible();
    const bar = canvas.getByRole("img");
    await expect(bar).toHaveAccessibleName("Agent worked 10s, Waited on you 10s");
    await expect(bar.children).toHaveLength(2);
    for (const [index, chip] of canvas
      .getByRole("region", { name: "Activity" })
      .querySelectorAll("dt span")
      .entries()) {
      await expect(getComputedStyle(bar.children[index]!).backgroundColor).toBe(
        getComputedStyle(chip).backgroundColor,
      );
    }
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "loadProfile",
      threadId,
      limit: 0,
    });
    const working: Conversation = { ...chat, status: "working" };
    useChats.setState({ chats: { [threadId]: working } });
    await expect(await canvas.findByText("Thinking…")).toBeVisible();
    const githubRequest: Conversation["githubRequest"] = {
      requestId: "post-comment",
      repo: "example/trails",
      action: { type: "write", change: { type: "comment", id: "42", body: "Route checked." } },
    };
    useChats.setState({ chats: { [threadId]: { ...working, githubRequest } } });
    await expect(await canvas.findByText("Waiting for approval")).toBeVisible();
    const secretRequest: Conversation["secretRequest"] = {
      requestId: "map-access",
      label: "Map access",
      reason: "Check route coverage",
      expiresAt: Date.now() + 60_000,
    };
    useChats.setState({ chats: { [threadId]: { ...working, secretRequest } } });
    await expect(await canvas.findByText("Waiting for your answer")).toBeVisible();
    useChats.setState({ chats: { [threadId]: working } });
    await expect(await canvas.findByText("Thinking…")).toBeVisible();
    useChats.setState({ chats: { [threadId]: chat } });
    await waitFor(() => expect(canvas.queryByText("Thinking…")).toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Open timeline" }));
    await expect(open).toHaveBeenCalledWith("timeline");
  },
});

export const DrillDown = meta.story({
  render: () => <Timeline threadId={threadId} onJump={onJump} />,
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByRole("row", { name: /Execute 8s combined 5s 25% 2/ }),
    ).toBeVisible();
    await expect(canvas.getByText("Queued 1.4s")).toBeVisible();
    await expect(canvas.getByText("Between turns 1m 3s")).toBeVisible();
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "loadProfile",
      threadId,
      limit: 50,
    });
    await userEvent.click(canvas.getByRole("button", { name: /Interrupted Check route coverage/ }));
    await expect(await canvas.findByRole("list", { name: "Turn timeline" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /Waiting for approval/ })).toBeNull();
    const list = canvas.getByRole("list", { name: "Turn timeline" });
    const bars = Array.from(list.querySelectorAll(".time-interval"), (bar) =>
      bar.getBoundingClientRect(),
    );
    const axis = list.getBoundingClientRect();
    await expect(bars).toHaveLength(5);
    const [thinking, approval, route, map, response] = bars;
    await expect(thinking!.left).toBeCloseTo(axis.left, 0);
    await expect(thinking!.right).toBeCloseTo(approval!.left, 0);
    await expect(approval!.right).toBeCloseTo(route!.left, 0);
    await expect(route!.right).toBeCloseTo(response!.left, 0);
    await expect(response!.right).toBeCloseTo(axis.right, 0);
    await expect(route!.top).toBe(thinking!.top);
    await expect(map!.top).toBeGreaterThan(route!.bottom);
    await expect(map!.left).toBeCloseTo(axis.left + axis.width * 0.75, 0);
    await expect(map!.width).toBeCloseTo(axis.width * 0.15, 0);
    await userEvent.click(
      canvas.getByRole("button", { name: /14s Run route tests Execute · completed 5s/ }),
    );
    await expect(onJump).toHaveBeenLastCalledWith({ threadId, position: 12 });
    await userEvent.click(
      canvas.getByRole("button", { name: /15s Run map tests Execute · completed 3s/ }),
    );
    await expect(onJump).toHaveBeenLastCalledWith({ threadId, position: 13 });
    await userEvent.click(canvas.getByRole("button", { name: /Responding/ }));
    await expect(onJump).toHaveBeenLastCalledWith({ threadId, position: 14 });
    // Position 13 still exists in this window, but a rewind invalidated its link.
    request.mockResolvedValueOnce({ ...page, turns: [{ ...turn, rewound: true }] });
    await userEvent.click(
      canvas.getByRole("button", { name: /15s Run map tests Execute · completed 3s/ }),
    );
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Couldn’t find this message");
    await expect(onJump).toHaveBeenCalledTimes(3);
    await userEvent.click(canvas.getByRole("button", { name: "Older turns" }));
    await expect(request).toHaveBeenCalledWith({
      type: "loadProfile",
      threadId,
      beforeTurn: turn.id,
      limit: 50,
    });
    await userEvent.click(await canvas.findByRole("button", { name: /Interrupted Rewound turn/ }));
    await expect(await canvas.findByText(/no longer in the thread/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Jump to prompt" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Newer turns" }));
    await userEvent.click(
      await canvas.findByRole("button", { name: /Interrupted Check route coverage/ }),
    );
    await expect(await canvas.findByRole("button", { name: "Jump to prompt" })).toBeEnabled();
    const timeline = canvas.getByRole("region", { name: "Timeline" });
    await expect(timeline.scrollWidth).toBeLessThanOrEqual(timeline.clientWidth);
    timeline.scrollTop = 0;
  },
});

export const Loading = meta.story({
  beforeEach() {
    request.mockReturnValueOnce(new Promise(() => {}));
  },
  render: () => <Timeline threadId={threadId} onJump={onJump} />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("status")).toHaveTextContent("Loading timing data");
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "loadProfile",
      threadId,
      limit: 50,
    });
    await expect(canvas.queryByRole("table")).toBeNull();
  },
});

export const LoadFailed = meta.story({
  beforeEach() {
    request.mockRejectedValueOnce(new Error("Private server details"));
  },
  render: () => <Timeline threadId={threadId} onJump={onJump} />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Couldn’t load timing data.");
    await expect(canvas.queryByText(/Private server details/)).toBeNull();
    await expect(canvas.getByRole("button", { name: "Retry" })).toBeEnabled();
  },
});

export const RewoundTurn = meta.story({
  render: () => <Timeline threadId={threadId} onJump={onJump} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Older turns" }));
    await userEvent.click(await canvas.findByRole("button", { name: /Interrupted Rewound turn/ }));
    await expect(await canvas.findByText(/no longer in the thread/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Jump to prompt" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Newer turns" })).toBeEnabled();
    await expect(request).toHaveBeenLastCalledWith({
      type: "loadProfile",
      threadId,
      turn: rewound.id,
      limit: 1,
    });
  },
});

export const Retry = meta.story({
  beforeEach() {
    request.mockRejectedValueOnce(new Error("Private server details"));
  },
  render: () => <Timeline threadId={threadId} onJump={onJump} />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Couldn’t load timing data.");
    await expect(canvas.queryByText(/Private server details/)).toBeNull();
    request.mockResolvedValueOnce({ ...page, more: false, turns: [] });
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(await canvas.findByText("No timing data")).toBeVisible();
    await expect(canvas.queryByRole("table")).toBeNull();
  },
});

let release: (profile: ThreadProfile) => void;
export const Reconnect = meta.story({
  beforeEach() {
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
  },
  render: () => <Timeline threadId={threadId} onJump={onJump} />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Loading timing data…")).toBeVisible();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    useChats.setState({ disconnected: true });
    await expect(await canvas.findByText("Reconnecting…")).toBeVisible();
    useChats.setState({ disconnected: false });
    await expect(await canvas.findByText("Agent worked")).toBeVisible();
    release({ ...page, revision: 1, more: false, turns: [] });
    await new Promise(requestAnimationFrame);
    await expect(canvas.queryByText("No timing data")).toBeNull();
    const update = (changes: Partial<Conversation>) => {
      useChats.setState({ chats: { [threadId]: { ...chat, status: "working", ...changes } } });
    };
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    update({ status: "starting" });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    update({});
    await new Promise(requestAnimationFrame);
    await expect(request).toHaveBeenCalledTimes(3);
    release({ ...page, more: false, turns: [] });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
    const question = {
      type: "question",
      requestId: "first",
      message: "Continue?",
      schema: null,
      url: null,
    } as const;
    update({ permissions: [question] });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(5));
    update({ permissions: [{ ...question, requestId: "second" }] });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(6));
    update({
      permissions: [
        { type: "permission", requestId: "second", title: "Check files", detail: "", options: [] },
      ],
    });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(7));
    update({ queue: [{ id: "queued", text: "Next route" }] });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(8));
    update({});
    await waitFor(() => expect(request).toHaveBeenCalledTimes(9));
    update({
      entries: [
        ...chat.entries.slice(0, -1),
        { threadId, position: 14, time: started + 19000, type: "agent", text: "More output" },
      ],
    });
    await new Promise(requestAnimationFrame);
    await expect(request).toHaveBeenCalledTimes(9);
    update({ status: "stopping" });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(10));
    update({ status: "ready" });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(11));
    // A fast turn can skip the busy patch completely.
    useChats.setState({
      chats: {
        [threadId]: {
          ...chat,
          entries: [
            ...chat.entries,
            {
              threadId,
              position: 15,
              time: started + 30000,
              type: "agent",
              text: "Ready.",
            },
          ],
        },
      },
    });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(12));
    await expect(canvas.queryByText("No timing data")).toBeNull();
    await expect(canvas.getByText("Between turns")).toBeVisible();
  },
});

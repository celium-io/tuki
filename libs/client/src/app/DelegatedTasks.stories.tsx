import { createHost, HostContext } from "../host/host";
import { expect, fn, mocked, within } from "storybook/test";
import type { TaskGraph, WorkspaceCommand } from "@tuki/protocol";
import { sampleHosts } from "../../.storybook/hosts";
import preview from "../../.storybook/preview";
import {
  setupWorkspace,
  workspaceFrame,
  request,
  child,
  chat,
  thread,
} from "../../.storybook/workspace";
import { useChats } from "../chat/store";
import { useSidePanel, ThreadDetails } from "./SidePanel";
import { ProjectResourcesPanel, ThreadReading } from "./ProjectReadings";
import { App } from "./App";
import { ProjectActivity } from "./ProjectActivity";
import { DependencyGraph, TaskDependencies, useTaskGraph } from "./TaskDependencies";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

function TaskPanelFixture() {
  const panel = useSidePanel(thread.id);
  return (
    <div className="side-view" style={{ width: "min(100%, 380px)", height: "100%" }}>
      <ThreadDetails panel={panel} />
    </div>
  );
}

export const DelegatedTasks = meta.story({
  render: () => <TaskPanelFixture />,
  beforeEach() {
    const reviewer = { ...thread, parentId: thread.id, title: "Review routes" };
    useChats.setState({
      threads: {
        demo: thread,
        routes: { ...reviewer, id: "routes", waiting: true },
        tests: { ...reviewer, id: "tests" },
        links: { ...reviewer, id: "links", title: "Check links" },
      },
      chats: {
        demo: {
          ...chat,
          entries: [child],
          liveChildren: ["worker"],
          delegatedTasks: [
            {
              taskId: "routes:1",
              groupId: "review",
              childId: "routes",
              title: reviewer.title,
              model: "meadow",
              status: "waiting",
              preview: "Should we keep the old route?",
            },
            {
              taskId: "tests:1",
              groupId: "review",
              childId: "tests",
              title: reviewer.title,
              status: "failed",
              preview: "The test run timed out.",
            },
            {
              taskId: "links:1",
              groupId: "links",
              childId: "links",
              title: "Check links",
              model: "pine",
              status: "completed",
              preview: "**All 18** `links` work.",
            },
          ],
        },
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    const tasks = within(canvas.getByRole("region", { name: "Delegated tasks" }));
    await expect(tasks.getByText("Launch 1 · 2 tasks")).toBeVisible();
    await expect(tasks.getByText("Launch 2 · 1 task")).toBeVisible();
    await expect(
      tasks.getByRole("button", {
        name: /Review routes.*Needs attention.*meadow.*keep the old route/,
      }),
    ).toBeEnabled();
    await expect(
      await tasks.findByRole("button", { name: /Check links.*Completed.*pine.*18 links work/ }),
    ).toBeVisible();
    await expect(canvas.queryByText("Related threads")).toBeNull();
    const native = canvas.getByRole("region", { name: "Provider subagents" });
    await expect(native).toHaveTextContent("Tests · Running");
    await expect(within(native).queryByRole("button")).toBeNull();
    await userEvent.click(tasks.getByRole("button", { name: /Review routes.*Failed/ }));
    await expect(request).toHaveBeenCalledWith({
      type: "thread",
      threadId: "tests",
      action: { type: "selectThread" },
    });
  },
});

export const UnavailableTasks = meta.story({
  tags: ["phone"],
  render: () => <TaskPanelFixture />,
  beforeEach() {
    useChats.setState({
      threads: { demo: { ...thread, restoredThrough: 3 } },
      chats: {
        demo: {
          ...chat,
          entries: [child],
          liveChildren: ["worker"],
          delegatedTasks: [
            {
              taskId: "removed:1",
              childId: "removed",
              title: "Review routes",
              status: "unavailable",
            },
          ],
        },
      },
    });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /Review routes.*Unavailable/ })).toBeDisabled();
    await expect(canvas.getByRole("region", { name: "Provider subagents" })).toHaveTextContent(
      "Tests · History",
    );
    await expect(canvas.queryByRole("button", { name: /Stop subagent/ })).toBeNull();
  },
});

function setupDependencies(fail = false, activity = false, manual = false) {
  const graph: TaskGraph = {
    revision: "first",
    tasks: [
      {
        parentId: thread.id,
        childId: "release",
        taskId: "release:3",
        title: "Publish the guide",
        time: 3,
        status: "waiting",
        blockers: ["links:1"],
      },
      {
        parentId: "routes",
        childId: "tests",
        taskId: "tests:2",
        title: "Check route permissions",
        time: 2,
        status: "running",
        blockers: [],
      },
      {
        parentId: thread.id,
        childId: "links",
        taskId: "links:1",
        title: "Verify links",
        time: 1,
        status: "completed",
        blockers: [],
      },
    ],
  };
  if (fail) {
    Object.assign(graph.tasks[2]!, { source: "plan", stage: "pending", status: "waiting" });
  }
  if (activity) {
    const base = Date.now() - 42 * 60000;
    for (const item of graph.tasks) item.time = base + (item.time - 1) * 180000;
    graph.tasks[0]!.blockers.push("tests:2");
    graph.tasks[0]!.waitedMs = 300000;
    graph.tasks[2]!.finished = base + 120000;
    graph.tasks[1]!.blockers = ["roles:4"];
    graph.tasks[1]!.time = base + 12 * 60000;
    graph.tasks.push(
      {
        taskId: "roles:4",
        childId: "roles",
        parentId: "routes",
        title: "Check roles",
        time: base + 60000,
        finished: base + 11 * 60000,
        status: "completed",
        blockers: [],
      },
      {
        taskId: "maps:5",
        childId: "maps",
        parentId: "maps",
        title: "Pack tiles",
        time: base + 120000,
        finished: base + 8 * 60000,
        status: "completed",
        stage: "completed",
        source: "plan",
        blockers: [],
      },
      {
        taskId: "maps:6",
        childId: "maps",
        parentId: "maps",
        title: "Render previews",
        time: base + 8 * 60000,
        status: "running",
        stage: "running",
        source: "plan",
        blockers: ["maps:5"],
      },
      {
        taskId: "demo:7",
        childId: thread.id,
        parentId: thread.id,
        title: "Check redirects",
        time: base + 20 * 60000,
        status: "waiting",
        stage: "waiting",
        source: "agent",
        blockers: ["tests:2"],
      },
    );
  }
  if (manual)
    graph.tasks.push({
      taskId: "manual:1",
      parentId: thread.id,
      childId: thread.id,
      title: "Review orchard map",
      source: "manual",
      stage: "pending",
      status: "waiting",
      time: 0,
      blockers: [],
    });
  let restoreAttempted = false;
  const remote = fn(async (command: WorkspaceCommand) => {
    if (manual && command.type === "thread" && command.action.type === "setArchived") {
      const threads = useChats.getState().threads;
      if (!restoreAttempted) {
        restoreAttempted = true;
        throw new Error("Could not restore the conversation.");
      }
      useChats.setState({ threads: { ...threads, draft: { ...threads.draft!, archived: false } } });
      return null;
    }
    if (command.type === "draftTask")
      throw new Error("Tasks changed. Refresh the project tasks and try again.");
    if (command.type === "hostResources")
      return {
        host: { cpu: 32, memory: 8 * 2 ** 30 },
        totalMemory: 16 * 2 ** 30,
        gpu: 7,
        threads: {
          demo: { cpu: 4, memory: 2 ** 29 },
          routes: { cpu: 14, memory: 2 ** 30 },
          maps: { cpu: 9, memory: 2 ** 31 },
        },
      };
    if (command.type === "editWork") {
      if (fail) throw new Error("Tasks changed. Refresh the project tasks and try again.");
      if (command.edit.action === "create")
        graph.tasks.push({
          taskId: "manual:1",
          parentId: command.ownerId,
          childId: command.ownerId,
          title: command.edit.title,
          source: "manual",
          stage: "pending",
          status: "waiting",
          time: Date.now(),
          blockers: [],
        });
      graph.revision = "updated";
      return null;
    }
    if (command.type === "taskGraph") return structuredClone(graph);
    if (command.type === "setTaskBlocker") {
      if (fail) throw new Error("Tasks changed. Refresh the project tasks and try again.");
      const task = graph.tasks.find((t) => t.taskId === command.taskId)!;
      task.blockers = command.blocked
        ? [...task.blockers, command.blockerId]
        : task.blockers.filter((id) => id !== command.blockerId);
      graph.revision = "second";
    }
  });
  Object.assign(window.tuki.remote, { request: remote });
  useChats.setState({
    threads: {
      demo: activity
        ? {
            ...thread,
            githubLinks: [
              {
                repo: "example/trails",
                kind: "pull",
                id: "42",
                title: "Release notes",
                revision: "review",
                status: "Open",
                watching: false,
              },
            ],
          }
        : thread,
      routes: {
        ...thread,
        id: "routes",
        title: "Release checks",
        githubLinks: activity
          ? [
              {
                repo: "example/trails",
                kind: "pull",
                id: "39",
                title: "Check routes",
                revision: "routes",
                status: "Review",
                watching: true,
              },
            ]
          : [],
      },
      ...(activity
        ? {
            maps: {
              ...thread,
              id: "maps",
              title: "Offline maps",
              githubLinks: [
                {
                  repo: "example/trails",
                  kind: "pull" as const,
                  id: "47",
                  title: "Map tools",
                  revision: "maps",
                  status: "Checks",
                  watching: true,
                },
              ],
            },
          }
        : {}),
    },
    chats: {
      demo: {
        ...chat,
        delegatedTasks: [
          {
            childId: "release",
            taskId: "release:3",
            title: "Publish the guide",
            status: "waiting",
          },
        ],
      },
    },
  });
}

export const ProjectDependencies = meta.story({
  render: () => <TaskPanelFixture />,
  beforeEach() {
    setupDependencies();
    // A follow-up can have a child receipt without a parent transcript link.
    useChats.setState({ chats: { demo: chat } });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Dependencies" }));
    const dialog = within(
      await within(document.body).findByRole("dialog", { name: "Task dependencies" }),
    );
    await expect(await dialog.findByText(/Blockers cleared/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: /Add blocker for Publish/ }));
    const choices = dialog.getByRole("combobox", { name: "Blocked by" });
    await userEvent.selectOptions(choices, "tests:2");
    await userEvent.click(dialog.getByRole("button", { name: "Add" }));
    await expect(await dialog.findByText(/Blocked by 1/)).toBeVisible();
    await expect(window.tuki.remote.request).toHaveBeenCalledWith({
      type: "setTaskBlocker",
      threadId: thread.id,
      root: thread.workspace,
      revision: "first",
      taskId: "release:3",
      blockerId: "tests:2",
      blocked: true,
    });
    await expect(dialog.getByRole("button", { name: /Remove blocker Verify links/ })).toBeEnabled();
  },
});

function InlineBlockers() {
  const scope = { threadId: thread.id, root: thread.workspace };
  const state = useTaskGraph(scope);
  return (
    <div className="dialog pa-detail">
      <DependencyGraph {...scope} state={state} taskId="roles:4" onClose={fn()} />
    </div>
  );
}

export const TaskBlockerChoices = meta.story({
  tags: ["phone"],
  render: () => <InlineBlockers />,
  beforeEach() {
    setupDependencies(false, true);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole("button", { name: /Add blocker for Check roles/ }),
    );
    const choices = canvas.getByRole("combobox", { name: "Blocked by" });
    // Check route permissions depends on Check roles directly, Publish the guide indirectly.
    await expect(
      within(choices).queryByRole("option", { name: /Check route permissions/ }),
    ).toBeNull();
    await expect(within(choices).queryByRole("option", { name: /Publish the guide/ })).toBeNull();
    await userEvent.selectOptions(choices, "links:1");
    const original = useChats.getState().threads;
    useChats.setState({
      threads: { ...original, demo: { ...original.demo!, title: "Other changes" } },
    });
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Choose a blocker again");
    await expect(choices).toHaveValue("");
    await expect(canvas.getByRole("button", { name: "Add" })).toBeDisabled();
    useChats.setState({ threads: original });
    await expect(
      await within(choices).findByRole("option", { name: /Verify links · Review changes · #1/ }),
    ).toBeInTheDocument();
    await expect(choices).toHaveValue("");
    await userEvent.selectOptions(choices, "links:1");
    await userEvent.click(canvas.getByRole("button", { name: "Add" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledWith({
      type: "setTaskBlocker",
      threadId: thread.id,
      root: thread.workspace,
      revision: "first",
      taskId: "roles:4",
      blockerId: "links:1",
      blocked: true,
    });
    await expect(
      await canvas.findByRole("button", { name: /Remove blocker Verify links/ }),
    ).toBeEnabled();
    await expect(canvas.queryByText(/Blocked by/)).toBeNull();
  },
});

export const EmptyDependencies = meta.story({
  render: () => <TaskDependencies threadId={thread.id} root={thread.workspace} />,
  beforeEach() {
    Object.assign(window.tuki.remote, {
      request: fn(async () => ({ revision: "empty", tasks: [] })).mockRejectedValueOnce(
        new Error("Offline"),
      ),
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Dependencies" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Couldn’t load");
    useChats.setState({ taskGraphRevision: "reconnected" });
    await expect(await dialog.findByText("No linkable tasks in this project.")).toBeVisible();
    await expect(dialog.queryByRole("alert")).toBeNull();
    await expect(dialog.queryByRole("button", { name: /Add blocker/ })).toBeNull();
  },
});

export const RejectedDependency = meta.story({
  tags: ["phone"],
  render: () => <TaskPanelFixture />,
  beforeEach() {
    setupDependencies(true);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Dependencies" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(
      await dialog.findByRole("button", { name: /Remove blocker Verify links/ }),
    );
    await expect(await dialog.findByRole("alert")).toHaveTextContent(
      "Tasks changed. Refresh the project tasks and try again.",
    );
    await expect(dialog.getByText("Pending")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Remove blocker Verify links/ })).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: /Add blocker for Publish/ }));
    await expect(dialog.getByRole("button", { name: "Add" })).toBeDisabled();
  },
});

export const LongSubagentHistory = meta.story({
  render: () => <TaskPanelFixture />,
  beforeEach() {
    const entries = Array.from({ length: 10_000 }, (_, position) => ({
      ...child,
      position,
      sessionId: `worker-${position}`,
      title: `Review ${position}`,
    }));
    useChats.setState({
      threads: { demo: thread },
      chats: { demo: { ...chat, entries, liveChildren: ["worker-0", "worker-9999"] } },
    });
  },
  play: async ({ canvas }) => {
    const region = canvas.getByRole("region", { name: "Provider subagents" });
    const rows = within(region).getAllByRole("paragraph");
    await expect(rows).toHaveLength(34);
    await expect(rows[0]).toHaveTextContent("Review 9999 · Running");
    await expect(rows[1]).toHaveTextContent("Review 0 · Running");
    await expect(rows[2]).toHaveTextContent("Review 9998 · History");
    await expect(rows.at(-1)).toHaveTextContent("Review 9967 · History");
  },
});

export const OpenProjectActivity = meta.story({
  render: () => <App />,
  beforeEach() {
    setupDependencies(false, true);
    useChats.setState({
      projectFolders: [
        { id: "trails", name: "trails", root: thread.workspace, primary: true, kind: "external" },
      ],
    });
  },
  play: async ({ canvas, userEvent }) => {
    const entry = canvas.getByRole("button", { name: "Project activity in trails" });
    await userEvent.click(entry);
    const activity = within(await canvas.findByRole("region", { name: "Project activity" }));
    await expect(await activity.findByText("Check route permissions")).toBeVisible();
    await expect(window.tuki.remote.request).toHaveBeenCalledWith({
      type: "taskGraph",
      threadId: thread.id,
      root: thread.workspace,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Back to chat" }));
    await expect(canvas.queryByRole("region", { name: "Project activity" })).toBeNull();
    // A previous sidebar click can arrive after opening activity on the cached thread.
    const { hosts, chats } = useChats.getState();
    useChats.setState({ hosts: sampleHosts(thread.id, thread.workspace) });
    const maps = await canvas.findByRole("button", { name: /^Offline maps/ });
    await userEvent.click(maps);
    mocked(window.tuki.remote.request).mockClear();
    await userEvent.click(entry);
    const selectActivity = expect.objectContaining({
      type: "thread",
      threadId: thread.id,
      action: { type: "selectThread" },
    });
    await expect(window.tuki.remote.request).toHaveBeenCalledWith(selectActivity);
    await expect(await canvas.findByRole("region", { name: "Project activity" })).toBeVisible();
    useChats.setState({ selected: "maps", chats: { ...chats, maps: chat } });
    await expect(
      await canvas.findByRole("button", { name: /^Offline maps/, current: "page" }),
    ).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "Project activity" })).toBeNull();
    useChats.setState({ selected: thread.id, hosts, chats });
    await expect(await canvas.findByRole("region", { name: "Project activity" })).toBeVisible();
    await expect(await canvas.findByText("Verify links")).toBeVisible();
    await userEvent.click(maps);
    await expect(canvas.queryByRole("region", { name: "Project activity" })).toBeNull();
    mocked(window.tuki.remote.request).mockClear();
    canvas.getByRole("button", { name: "Project actions for trails" }).focus();
    await userEvent.keyboard("{Enter}");
    const menu = within(document.body);
    await userEvent.click(await menu.findByRole("menuitem", { name: "Project activity" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledWith(selectActivity);
    await expect(await canvas.findByText("Verify links")).toBeVisible();
  },
});

function Board() {
  return <ProjectActivity threadId={thread.id} root={thread.workspace} onChat={fn()} />;
}
export const ManualTask = meta.story({
  render: () => <Board />,
  beforeEach() {
    setupDependencies(false, false, true);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^Review orchard map/ }));
    const detail = within(
      await within(document.body).findByRole("dialog", { name: "Review orchard map" }),
    );
    await expect(detail.getByRole("button", { name: "Create draft" })).toBeEnabled();
    await expect(detail.getByRole("button", { name: "Pending" })).toBeDisabled();
    await expect(detail.getByText(/You update the status/)).toBeVisible();
  },
});

export const ManualTaskRecovery = meta.story({
  tags: ["phone"],
  render: () => <Board />,
  beforeEach() {
    setupDependencies(false, false, true);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^Review orchard map/ }));
    const detail = within(
      await within(document.body).findByRole("dialog", { name: "Review orchard map" }),
    );
    const screen = within(document.body);
    await userEvent.click(await screen.findByRole("button", { name: "Rename" }));
    const input = screen.getByLabelText("Task title");
    await userEvent.clear(input);
    await userEvent.type(input, "Check irrigation");
    const graph = await window.tuki.remote.request({
      type: "taskGraph",
      threadId: thread.id,
      root: thread.workspace,
    });
    graph.tasks.find((t) => t.taskId === "manual:1")!.title = "Inspect orchard map";
    mocked(window.tuki.remote.request).mockResolvedValueOnce({ ...graph, revision: "changed" });
    useChats.setState({ taskGraphRevision: "changed" });
    await expect(await screen.findByRole("dialog", { name: "Inspect orchard map" })).toBeVisible();
    await expect(screen.getByLabelText("Task title")).toHaveValue("Check irrigation");
    await expect(screen.getByRole("button", { name: "Save title" })).toBeDisabled();
    await expect(screen.getByRole("button", { name: "Keep my title" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Keep my title" }));
    await expect(screen.getByRole("button", { name: "Save title" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Discard edit" }));
    await userEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    useChats.setState({ taskGraphRevision: "restored" });
    await expect(await screen.findByRole("dialog", { name: "Review orchard map" })).toBeVisible();
    await userEvent.click(detail.getByRole("button", { name: "Create draft" }));
    await expect(await detail.findByRole("alert")).toHaveTextContent("Tasks changed.");
    const previous = useChats.getState().threads;
    const draft = { ...thread, id: "draft", parentId: thread.id, manualTaskId: "manual:1" };
    useChats.setState({ threads: { ...previous, draft: { ...draft, archived: true } } });
    const restore = await detail.findByRole("button", { name: "Restore conversation" });
    await userEvent.click(restore);
    await expect(await detail.findByRole("alert")).toHaveTextContent("Could not restore");
    await expect(restore).toBeEnabled();
    await userEvent.click(restore);
    await expect(await detail.findByRole("button", { name: "Continue" })).toBeEnabled();
    await expect(detail.queryByRole("button", { name: "Create draft" })).toBeNull();
  },
});

export const ProjectActivityBoard = meta.story({
  render: () => <Board />,
  beforeEach() {
    setupDependencies(false, true);
  },
  play: async ({ canvas, userEvent }) => {
    const owner = within(await canvas.findByRole("region", { name: "Release checks" }));
    await expect(await owner.findByText("Check route permissions")).toBeVisible();
    await expect(await owner.findByText("14%")).toBeVisible();
    const previous = useChats.getState().threads;
    useChats.setState({
      threads: {
        ...previous,
        finished: { ...thread, id: "finished", title: "Finished survey", hasLocalTurn: true },
      },
    });
    await expect(
      await canvas.findByRole("heading", { level: 2, name: "Recently finished" }),
    ).toBeVisible();
    useChats.setState({ threads: previous });
    await userEvent.click(canvas.getByRole("button", { name: /Check redirects/ }));
    const detail = within(
      await within(document.body).findByRole("dialog", { name: "Check redirects" }),
    );
    await expect(detail.getByRole("button", { name: "Completed" })).toBeEnabled();
    await expect(detail.getByRole("button", { name: "Cancelled" })).toBeEnabled();
    await expect(detail.queryByRole("button", { name: /Pending|Running|Waiting/ })).toBeNull();
    await userEvent.click(detail.getByRole("button", { name: "Close task" }));
    await expect(canvas.getByRole("button", { name: /Trace impact/ })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Trace impact" }));
    await expect(canvas.queryByText("Verify links")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "All tasks" }));
    await expect(canvas.getByText("Verify links")).toBeVisible();
    await expect(canvas.getByRole("button", { name: /#42 Open/ })).toBeVisible();
  },
});
let linked: ReturnType<typeof createHost>;
export const ProjectActivityTimeline = meta.story({
  render: () => (
    <HostContext value={linked}>
      <Board />
    </HostContext>
  ),
  beforeEach() {
    setupDependencies(false, true);
    const platform = { ...window.tuki, remote: { ...window.tuki.remote } };
    linked = createHost("orchard", () => platform);
    linked.chats.setState(useChats.getState());
    const local = useChats.getState().threads;
    useChats.setState({
      threads: { ...local, routes: { ...local.routes!, title: "Other checks" } },
    });
    Object.assign(window.tuki.remote, { request: fn(async () => null) });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Timeline" }));
    await userEvent.click(canvas.getByText("Host resources"));
    await expect(await canvas.findByRole("img", { name: "GPU utilization" })).toBeVisible();
    await expect(await canvas.findAllByText("7%")).toHaveLength(2);
    await userEvent.click(canvas.getByRole("button", { name: "Task" }));
    const dialog = within(await within(document.body).findByRole("dialog", { name: "Add task" }));
    await userEvent.selectOptions(dialog.getByRole("combobox"), "routes");
    const title = dialog.getByRole("textbox", { name: "Task title" });
    const create = dialog.getByRole("button", { name: "Create task" });
    const pasted = "🌿".repeat(160) + "!";
    await userEvent.click(title);
    await userEvent.paste("Check\tnotes");
    await expect(title).toHaveAccessibleDescription("Remove control characters from the title.");
    await expect(create).toBeDisabled();
    await userEvent.clear(title);
    await userEvent.paste(pasted);
    await expect(title).toHaveValue(pasted);
    await expect(title).toHaveAccessibleDescription("1 character over the 160-character limit.");
    await expect(create).toBeDisabled();
    await userEvent.keyboard("{Backspace}");
    await expect(title).toHaveValue("🌿".repeat(160));
    await expect(create).toBeEnabled();
    await userEvent.clear(title);
    await userEvent.type(title, "Audit redirects");
    await userEvent.click(create);
    const lane = within(await canvas.findByRole("region", { name: "Release checks" }));
    await expect(await lane.findByText("Audit redirects")).toBeVisible();
    await expect(linked.platform.remote.request).toHaveBeenCalledWith({
      type: "editWork",
      threadId: "demo",
      root: thread.workspace,
      ownerId: "routes",
      expectedOwner: {
        title: "Release checks",
        provider: linked.chats.getState().threads.routes!.provider,
      },
      revision: "first",
      edit: { action: "create", title: "Audit redirects" },
    });
    await userEvent.click(lane.getByRole("button", { name: "Release checks" }));
    await expect(linked.platform.remote.request).toHaveBeenCalledWith({
      type: "thread",
      threadId: "routes",
      handoffPosition: linked.chats.getState().threads.routes?.handoffPosition,
      action: { type: "selectThread" },
    });
    await expect(window.tuki.remote.request).not.toHaveBeenCalled();
  },
});
export const NarrowActivity = meta.story({
  render: () => (
    <div style={{ width: "min(100%,360px)" }}>
      <Board />
    </div>
  ),
  beforeEach() {
    setupDependencies(true, true);
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(/Depends on Verify links/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Task" }));
    const dialog = within(await within(document.body).findByRole("dialog", { name: "Add task" }));
    await userEvent.type(dialog.getByRole("textbox"), "Review notes");
    await userEvent.click(dialog.getByRole("button", { name: "Create task" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent(
      "Tasks changed. Refresh the project tasks and try again.",
    );
    await expect(dialog.getByRole("textbox")).toHaveValue("Review notes");
  },
});

export const ActivityResources = meta.story({
  tags: ["phone"],
  render: () => (
    <div className="project-activity">
      <section aria-label="Release checks">
        <ThreadReading
          reading={{ cpu: 1, memory: 2 ** 29 }}
          childrenByTask={[
            { id: "tests:1", title: "Verify routes", reading: { cpu: 3, memory: 2 ** 29 } },
          ]}
        />
      </section>
      <section aria-label="Offline maps">
        <ThreadReading childrenByTask={[]} />
      </section>
      <ProjectResourcesPanel
        samples={[14, 28, 19, 8].map((cpu, i) => ({
          time: 1000 * i,
          value: { host: { cpu, memory: 2 ** 30 }, gpu: null, totalMemory: 2 ** 33, threads: {} },
        }))}
      />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const lane = within(canvas.getByRole("region", { name: "Release checks" }));
    await userEvent.click(lane.getByText("4%"));
    await expect(lane.getByText(/Verify routes/)).toBeVisible();
    await expect(lane.getByText("1.0 GiB")).toBeVisible();
    await userEvent.click(canvas.getByText("Host resources"));
    await expect(canvas.getByRole("img", { name: "RAM utilization" })).toBeVisible();
    await userEvent.click(canvas.getByText("Host resources"));
    await expect(canvas.getByText("Host resources").closest("details")).not.toHaveAttribute("open");
  },
});
export const OfflineActivity = meta.story({
  render: () => <Board />,
  beforeEach() {
    setupDependencies();
    useChats.setState({ disconnected: true });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Reconnect");
    await expect(canvas.getByRole("button", { name: "Task" })).toBeDisabled();
    await expect(window.tuki.remote.request).not.toHaveBeenCalled();
  },
});

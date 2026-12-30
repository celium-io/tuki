import { expect, fn, waitFor, within } from "storybook/test";
import type { ProjectActions as Catalog, WorkspaceCommand } from "@tuki/protocol";
import preview, { checked } from "../../.storybook/preview";
import { localCapabilities } from "../platform/platform";
import { ProjectActions, type ActionTab } from "./ProjectActions";
import { JobWaitNotice, ManagedJobs } from "./ManagedJobs";
import { useChats } from "../chat/state";
import { usePreferences } from "../preferences/store";
import { WorkspacePanel, TerminalPanel } from "../workspace";

const root = "D:/projects/trails";
const path = "D:/projects/trail-api";
const context = { threadId: "map", root };
const action = {
  id: "check",
  label: "Check",
  command: "echo trail-ready",
  hook: null,
  preview: null,
};
const catalog: Catalog = {
  revision: "first",
  shared: [action],
  local: [],
  trusted: [],
  unattended: [],
  unattendedChanged: [],
};
const request = fn(async (command: WorkspaceCommand) => {
  if (command.type !== "projectActions") return;
  const op = command.operation;
  switch (op.type) {
    case "inspect":
      return catalog;
    case "save":
      return { ...catalog, local: [op.action], revision: "saved" };
    case "delete":
      return catalog;
    case "trust":
      return { ...catalog, revision: "second", trusted: op.trusted ? [op.id] : [] };
    case "unattended":
      return {
        ...catalog,
        revision: "third",
        trusted: ["check"],
        unattended: op.allowed ? [op.id] : [],
      };
    case "run":
      return;
  }
});
function showJobs() {
  useChats.setState({
    jobs: [
      {
        id: "build",
        label: "Build trail maps",
        resource: "heavy",
        running: true,
        workflowId: "build",
        threadId: null,
      },
      {
        id: "perf",
        label: "Measure rendering",
        resource: "performance",
        running: false,
        threadId: context.threadId,
        workflowId: null,
      },
    ],
  });
  return catalog;
}

const query = fn(async (folder: string) => ({
  type: "changes",
  changes: [],
  branch: folder === root ? "main" : "fix/trails",
}));
let emit: ((event: import("@tuki/protocol").TerminalEvent) => void) | undefined;
let previewNoticeAtAttach = "";
const started = fn<(tab: ActionTab) => void>();
const meta = preview.meta({
  title: "Workspace/Project actions",
  component: ProjectActions,
  args: { context, close: fn(), started },
  decorators: [
    (Story) => (
      <div style={{ height: "100vh" }}>
        <Story />
      </div>
    ),
  ],
  beforeEach() {
    const previous = window.tuki;
    const state = useChats.getState();
    const prefs = usePreferences.getState();
    useChats.setState({ projects: [root, path], selected: context.threadId });
    usePreferences.setState({ trackedRepositories: { [root]: [{ path, id: "api" }] } });
    request.mockReset();
    query.mockClear();
    started.mockClear();
    Object.assign(window, {
      tuki: {
        capabilities: localCapabilities,
        remote: { request },
        workspace: {
          query,
          onTerminal: (id: string, receive: typeof emit) => {
            if (id === "preview")
              previewNoticeAtAttach =
                document.querySelector(".ws-preview-error")?.textContent ?? "";
            emit = receive;
            return () => {
              emit = undefined;
            };
          },
          terminal: fn(),
        },
      },
    });
    return () => {
      Object.assign(window, { tuki: previous });
      useChats.setState(state);
      usePreferences.setState(prefs);
    };
  },
});
export const Loading = meta.story({
  beforeEach() {
    request.mockReturnValueOnce(new Promise(() => {}));
  },
  play: async () => {
    const dialog = within(document.body);
    await expect(await dialog.findByRole("status")).toHaveTextContent("Reading project actions…");
    await expect(dialog.queryByRole("button", { name: "Trust command" })).toBeNull();
    await expect(dialog.getByRole("button", { name: "Close project actions" })).toBeEnabled();
  },
});
export const Empty = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({ ...catalog, shared: [] });
  },
  play: async () => {
    const dialog = within(document.body);
    await expect(
      await dialog.findByText(/Add a local action or share an actions list/),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Add local action" })).toBeEnabled();
    await expect(dialog.queryByRole("button", { name: "Trust command" })).toBeNull();
  },
});
export const CleanupHook = meta.story({
  args: { context: { ...context, hook: "cleanup" } },
  beforeEach() {
    request.mockResolvedValueOnce({
      ...catalog,
      shared: [{ ...action, hook: "cleanup" }],
    });
  },
  play: async ({ args, userEvent }) => {
    const dialog = within(document.body);
    await expect(await dialog.findByText("Worktree cleanup")).toBeVisible();
    await expect(await dialog.findByRole("button", { name: "Run Check" })).toBeDisabled();
    await expect(dialog.queryByRole("button", { name: "Add local action" })).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Skip cleanup" }));
    await expect(args.close).toHaveBeenCalledOnce();
    await expect(started).not.toHaveBeenCalled();
    await expect(request).toHaveBeenCalledTimes(1);
  },
});
export const RunFailed = meta.story({
  play: async ({ args, userEvent }) => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole("button", { name: "Trust command" }));
    await expect(await dialog.findByRole("button", { name: "Revoke trust" })).toBeEnabled();
    request.mockRejectedValueOnce(new Error("The command changed. Refresh and review it again."));
    await userEvent.click(dialog.getByRole("button", { name: "Run Check" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("The command changed.");
    await expect(dialog.getByRole("button", { name: "Refresh project actions" })).toBeEnabled();
    await expect(args.close).not.toHaveBeenCalled();
    await expect(started).not.toHaveBeenCalled();
  },
});
export const RunProject = meta.story({
  args: { context: { ...context, launch: true } },
  beforeEach() {
    request.mockResolvedValueOnce({
      ...catalog,
      shared: [
        {
          ...action,
          label: "Start site",
          command: "npm run dev",
          preview: "http://localhost:3000",
        },
      ],
    });
  },
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await expect(await dialog.findByRole("button", { name: "Run Start site" })).toBeDisabled();
    await userEvent.click(dialog.getByRole("button", { name: "Use this address" }));
    const address = dialog.getByRole("textbox", { name: /Already running/ });
    await expect(address).toHaveValue("http://localhost:3000");
    await userEvent.clear(address);
    await userEvent.type(address, "https://example.org:3000");
    await userEvent.click(dialog.getByRole("button", { name: "Open local app" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Enter a port");
    await checked(expect(request).toHaveBeenCalledTimes(1), {
      operations: request.mock.calls.map(([command]) =>
        command.type === "projectActions" ? command.operation.type : command.type,
      ),
    });
    await checked(expect(started).not.toHaveBeenCalled(), { launches: started.mock.calls.length });
  },
});

export const Review = meta.story({
  play: async () => {
    const dialog = within(document.body);
    await expect(await dialog.findByRole("button", { name: "Run Check" })).toBeDisabled();
    await expect(dialog.getByText("echo trail-ready")).toBeVisible();
    await expect(request).toHaveBeenCalledTimes(1);
    request.mockImplementationOnce(async () => showJobs());
  },
});
export const ConflictingLocalAction = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({
      ...catalog,
      revision: "conflict",
      conflict:
        "The action ID ‘check’ must be unique. Delete the local action or change its ID in tuki.json.",
      local: [{ ...action, label: "Local check", command: "echo local" }],
    });
  },
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await expect(await dialog.findByRole("alert")).toHaveTextContent("must be unique");
    await expect(dialog.getByRole("button", { name: "Run Check" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Run Local check" })).toBeDisabled();
    for (const button of dialog.getAllByRole("button", { name: "Trust command" })) {
      await expect(button).toBeDisabled();
    }
    await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "projectActions",
      ...context,
      operation: { type: "delete", revision: "conflict", id: "check" },
    });
    await expect(dialog.queryByRole("alert")).toBeNull();
    await expect(dialog.queryByText("echo local")).toBeNull();
    await expect(dialog.getByText("echo trail-ready")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Trust command" })).toBeEnabled();
    await expect(started).not.toHaveBeenCalled();
  },
});
export const BrokenConfiguration = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({
      ...catalog,
      shared: [],
      problem: "tuki.json, line 4, column 7: trailing comma.",
      local: [{ ...action, label: "Local check" }],
    });
  },
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await expect(await dialog.findByRole("alert")).toHaveTextContent(
      "tuki.json, line 4, column 7: trailing comma. Fix the file, then refresh to use its actions. Local actions still work.",
    );
    await expect(dialog.getByRole("button", { name: "Trust command" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Add local action" })).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: "Refresh project actions" }));
    await waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
    await expect(await dialog.findByRole("button", { name: "Run Check" })).toBeVisible();
    request.mockResolvedValueOnce({
      ...catalog,
      shared: [],
      problem: "tuki.json, line 4, column 7: trailing comma.",
      local: [{ ...action, label: "Local check" }],
    });
    await userEvent.click(dialog.getByRole("button", { name: "Refresh project actions" }));
    await expect(await dialog.findByRole("alert")).toBeVisible();
  },
});
export const BrokenSetupHook = meta.story({
  args: { context: { ...context, hook: "setup" } },
  beforeEach() {
    request.mockResolvedValueOnce({
      ...catalog,
      shared: [],
      problem: "tuki.json, line 4, column 7: trailing comma.",
    });
  },
  play: async ({ args }) => {
    const dialog = within(document.body);
    await expect(await dialog.findByRole("alert")).toHaveTextContent("line 4, column 7");
    await expect(dialog.getByRole("button", { name: "Skip setup" })).toBeEnabled();
    await expect(args.close).not.toHaveBeenCalled();
  },
});
export const AllowUnattendedRuns = meta.story({
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    const button = (name: string) => dialog.getByRole("button", { name });
    await dialog.findByRole("button", { name: "Trust command" });
    await expect(dialog.queryByRole("button", { name: "Allow unattended runs" })).toBeNull();
    await userEvent.click(button("Trust command"));
    await userEvent.click(await dialog.findByRole("button", { name: "Allow unattended runs" }));
    // Opening the explanation grants nothing.
    await expect(request).toHaveBeenCalledTimes(2);
    await expect(dialog.getByText("You also trust future code it runs.")).toBeVisible();
    await userEvent.click(button("Cancel"));
    await expect(dialog.queryByRole("group", { name: "Allow unattended runs" })).toBeNull();
    await userEvent.click(button("Allow unattended runs"));
    await userEvent.click(button("Trust future code and allow"));
    await expect(request).toHaveBeenLastCalledWith({
      type: "projectActions",
      ...context,
      operation: { type: "unattended", revision: "second", id: "check", allowed: true },
    });
    await expect(await dialog.findByText(/unattended runs allowed/)).toBeVisible();
    await userEvent.click(button("Stop unattended runs"));
    await expect(request).toHaveBeenLastCalledWith({
      type: "projectActions",
      ...context,
      operation: { type: "unattended", revision: "third", id: "check", allowed: false },
    });
    await userEvent.click(await dialog.findByRole("button", { name: "Allow unattended runs" }));
  },
});
export const UnattendedRunsNeedReview = meta.story({
  beforeEach() {
    const changed = { ...catalog, unattendedChanged: ["check"] };
    request
      .mockResolvedValueOnce(changed)
      .mockResolvedValueOnce({ ...changed, revision: "second", trusted: ["check"] })
      // Keep both choices on screen for the visual check.
      .mockResolvedValueOnce({ ...changed, revision: "second", trusted: ["check"] });
  },
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await expect(await dialog.findByText(/unattended runs need review/)).toBeVisible();
    // An earlier approval can end without trusting the changed command first.
    await expect(dialog.queryByRole("button", { name: "Allow unattended runs" })).toBeNull();
    await expect(dialog.getByRole("button", { name: "Stop unattended runs" })).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: "Trust command" }));
    await expect(
      await dialog.findByRole("button", { name: "Allow unattended runs" }),
    ).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: "Stop unattended runs" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "projectActions",
      ...context,
      operation: { type: "unattended", revision: "second", id: "check", allowed: false },
    });
  },
});
export const UnattendedActionMissing = meta.story({
  beforeEach() {
    const missing = {
      ...catalog,
      shared: [],
      problem: "tuki.json, line 3, column 5: trailing comma.",
      unattendedChanged: ["check"],
    };
    request.mockResolvedValueOnce(missing).mockResolvedValueOnce(missing);
  },
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    const stop = await dialog.findByRole("button", { name: "Stop unattended runs" });
    const row = within(stop.closest("li")!);
    await expect(row.getByText("check")).toBeVisible();
    await expect(row.getByText(/unattended runs need review/)).toBeVisible();
    // Nothing here can be reviewed, so the approval can only end.
    await expect(row.getAllByRole("button")).toHaveLength(1);
    await userEvent.click(stop);
    await expect(request).toHaveBeenLastCalledWith({
      type: "projectActions",
      ...context,
      operation: { type: "unattended", revision: "first", id: "check", allowed: false },
    });
  },
});
export const RunReviewed = meta.story({
  beforeEach() {
    useChats.setState({
      threads: {
        map: {
          id: "map",
          workspace: root,
          title: "Review",
          provider: "claude",
          draft: "",
          updated: 1,
          githubLinks: [
            {
              repo: "example/project",
              kind: "pull",
              id: "12",
              title: "Fix search",
              revision: "initial",
              watching: true,
              status: "open",
            },
          ],
        },
      },
    });
  },
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole("button", { name: "Trust command" }));
    await expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation: { type: "trust", id: "check", revision: "first", trusted: true },
      }),
    );
    await expect(started).not.toHaveBeenCalled();
    await expect(await dialog.findByRole("button", { name: "Revoke trust" })).toBeEnabled();
    await userEvent.selectOptions(dialog.getByLabelText("Record local result"), "initial");
    await userEvent.selectOptions(dialog.getByLabelText("Check scope"), "full");
    await userEvent.click(dialog.getByRole("button", { name: "Run Check" }));
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    showJobs();
    await expect(await dialog.findByText("Running")).toBeVisible();
    await expect(dialog.getByText("Waiting")).toBeVisible();
    await expect(dialog.getByText("Measure rendering")).toBeVisible();
    useChats.setState({ jobs: [] });
    await waitFor(() => expect(dialog.queryByText("Jobs on this host")).toBeNull());
    const [tab] = started.mock.calls[0]!;
    await expect(tab.id).toMatch(/^[a-f0-9-]{36}$/);
    await expect(tab.label).toBe("Check");
    await expect(request).toHaveBeenLastCalledWith({
      type: "projectActions",
      ...context,
      operation: {
        type: "run",
        id: "check",
        revision: "second",
        terminalId: tab.id,
        verification: { linkRevision: "initial", scope: "full" },
      },
    });
    const linked = useChats.getState().threads;
    useChats.setState({ threads: {} });
    await expect(await dialog.findByRole("alert")).toHaveTextContent(
      "Choose the pull request again",
    );
    const run = dialog.getByRole("button", { name: "Run Check" });
    await expect(run).toBeDisabled();
    await userEvent.selectOptions(dialog.getByLabelText("Record local result"), "");
    await expect(dialog.queryByLabelText("Record local result")).toBeNull();
    await userEvent.click(run);
    await waitFor(() => expect(started).toHaveBeenCalledTimes(2));
    await expect(request).toHaveBeenLastCalledWith({
      type: "projectActions",
      ...context,
      operation: {
        type: "run",
        id: "check",
        revision: "second",
        terminalId: started.mock.calls[1]![0].id,
      },
    });
    // Refresh after the other viewer links the pull request again.
    request.mockImplementationOnce(async () => {
      useChats.setState({ threads: linked });
      return { ...catalog, shared: [{ ...action, command: "npm test" }], trusted: ["check"] };
    });
  },
});
export const EditAndUntrack = meta.story({
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole("button", { name: "Add local action" }));
    await userEvent.type(dialog.getByLabelText("Action ID"), "start");
    await userEvent.type(dialog.getByLabelText("Button label"), "Start");
    await userEvent.type(dialog.getByLabelText("Command"), "npm run dev");
    await userEvent.selectOptions(dialog.getByLabelText("Resource use"), "light");
    await userEvent.type(dialog.getByLabelText("Optional preview"), "http://localhost:3000");
    await userEvent.click(dialog.getByRole("button", { name: "Save action" }));
    await expect(await dialog.findByRole("button", { name: "Run Start" })).toBeDisabled();
    await expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation: expect.objectContaining({
          action: expect.objectContaining({ resource: "light" }),
        }),
      }),
    );
    await expect(dialog.getByText(/Local · light/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
    await expect(dialog.queryByRole("button", { name: "Run Start" })).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Untrack" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "untrackRepository",
      ...context,
      id: "api",
    });
  },
});
export const RepositoryPicker = meta.story({
  render: () => <WorkspacePanel root={root} tab="changes" onAttach={fn()} onPreview={fn()} />,
  play: async ({ canvas, userEvent }) => {
    await canvas.findByText("main");
    await userEvent.selectOptions(canvas.getByLabelText("Git repository folder"), "api");
    await expect(await canvas.findByText("fix/trails")).toBeVisible();
    await expect(query).toHaveBeenLastCalledWith(
      path,
      { type: "changes", staging: true },
      { threadId: "map", id: "api" },
    );
    useChats.setState({ selected: "another-thread" });
    await expect(await canvas.findByText("main")).toBeVisible();
    await expect(canvas.getByLabelText("Git repository folder")).toHaveValue("");
    await expect(query).toHaveBeenLastCalledWith(
      root,
      { type: "changes", staging: true },
      undefined,
    );
  },
});
const queuedCheck = {
  id: "check",
  label: "Check",
  resource: "heavy",
  running: false,
  threadId: context.threadId,
  workflowId: null,
} as const;
export const ActionTerminal = meta.story({
  beforeEach() {
    useChats.setState({ jobs: [{ ...queuedCheck, waiting: "cpu" }] });
  },
  render: () => (
    <>
      <ManagedJobs />
      <TerminalPanel
        root={root}
        action={{
          root,
          id: "sample",
          label: queuedCheck.label,
          pending: [{ queued: true, jobId: queuedCheck.id }],
        }}
        onClose={fn()}
      />
    </>
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "Terminal Check" })).toBeVisible();
    const status = await canvas.findByRole("status");
    await expect(status).toHaveTextContent("Waiting for CPU usage to drop.");
    useChats.setState({ jobs: [{ ...queuedCheck, waiting: "memory" }] });
    await waitFor(() => expect(status).toHaveTextContent("Waiting for more available memory."));
    const jobs = within(canvas.getByRole("region", { name: "Jobs on this host" }));
    await expect(jobs.getByRole("listitem")).toHaveTextContent(/Check.*Heavy.*Waiting/);
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
    emit?.({ queued: false });
    useChats.setState({ jobs: [{ ...queuedCheck, running: true }] });
    await expect(await jobs.findByText("Running")).toBeVisible();
    await waitFor(() => expect(canvas.queryByRole("status")).toBeNull());
    emit?.({ data: "trail-ready" });
    emit?.({ exitCode: 0 });
    useChats.setState({ jobs: [] });
    await waitFor(() =>
      expect(canvas.queryByRole("region", { name: "Jobs on this host" })).toBeNull(),
    );
    await waitFor(() =>
      expect(document.querySelector(".xterm-rows")).toHaveTextContent(
        /trail-ready.*Shell exited with code 0/,
      ),
    );
    await expect(canvas.queryByRole("button", { name: "Restart shell" })).toBeNull();
  },
});

export const WaitingForBenchmark = meta.story({
  beforeEach() {
    useChats.setState({
      jobs: [
        { ...queuedCheck, id: "measure", label: "Measure", running: true, resource: "performance" },
        { ...queuedCheck, waiting: { job: "measure" } },
      ],
    });
  },
  render: () => (
    <div style={{ width: 320, height: 500 }}>
      <div className="ws-terminal">
        <JobWaitNotice jobId={queuedCheck.id} cancel={fn()} />
      </div>
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "Waiting for Measure to finish. Performance jobs run alone.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "View jobs" }));
    const jobs = within(canvas.getByRole("region", { name: "Jobs on this host" }));
    await expect(jobs.getByText("Measure").closest('[role="listitem"]')).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(jobs.getByText("Running")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Hide jobs" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(canvas.queryByRole("region", { name: "Jobs on this host" })).toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("region", { name: "Jobs on this host" })).toBeVisible();
  },
});

export const PreviewUnavailable = meta.story({
  beforeEach() {
    previewNoticeAtAttach = "";
  },
  render: () => (
    <TerminalPanel
      root={root}
      onClose={fn()}
      action={{
        root,
        id: "preview",
        label: "Preview",
        pending: [
          {
            data: "Preview skipped. Port 3000 was already in use. Stop the other server or choose a different port.",
            previewError: true,
          },
          { data: "Start failed: EADDRINUSE" },
          { exitCode: 1 },
        ],
      }}
    />
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "Port 3000 was already in use",
    );
    await waitFor(() =>
      expect(document.querySelector(".xterm-rows")).toHaveTextContent(
        /EADDRINUSE.*Shell exited with code 1/,
      ),
    );
    await expect(previewNoticeAtAttach).toContain("Port 3000 was already in use");
  },
});

import { expect, fn, mocked, spyOn } from "storybook/test";
import preview, { checked } from "../../../.storybook/preview";
// The app loads these styles before the page. Equal rules depend on the order.
import "../../preferences/preferences.css";
import { Schedules } from "./Schedules";
import { useModelPreviews } from "../../chat/modelPreviews";
import { useChats } from "../../chat/store";
import { useAgents } from "../../agents/agents";
import { usePreferences } from "../../preferences/store";

const root = "D:/projects/trails";
const task = {
  id: "weekly",
  revision: "r1",
  enabled: true,
  lastThreadId: null,
  lastRunAt: null,
  nextRunAt: Date.now() + 3600000,
  spec: {
    name: "Review open changes",
    prompt: "Summarize the last day of changes and flag risky edits.",
    root,
    provider: "claude",
    timing: {
      type: "weekly" as const,
      days: [1, 2, 3, 4, 5],
      time: "09:00",
      zone: "UTC",
    },
  },
};
const meta = preview.meta({
  title: "Workspace/Scheduled tasks",
  component: Schedules,
  args: { onClose: fn(), request: fn(async () => {}) },
  beforeEach() {
    const previous = useChats.getState();
    useChats.setState({
      projects: [root],
      selected: "example",
      threads: {
        example: {
          id: "example",
          title: "Check tests",
          workspace: root,
          provider: "claude",
          updated: Date.now(),
          draft: "",
        },
      },
      schedules: [task],
      chats: {},
    });
    return () => useChats.setState(previous, true);
  },
  decorators: [
    function Workspace(Story) {
      return (
        <div className="prefs" style={{ display: "block", height: "100vh", overflow: "auto" }}>
          <div className="prefs-body">
            <h1>Scheduled tasks</h1>
            <Story />
          </div>
        </div>
      );
    },
  ],
});

export const WaitingForSlot = meta.story({
  beforeEach: () => useChats.setState({ schedules: [{ ...task, nextRunAt: Date.now() - 60_000 }] }),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Task list" })).toBeVisible();
    await expect(canvas.getByText(/^Waiting to start · due /)).toBeVisible();
    await expect(
      canvas.getByText(/Up to four work at once, including workflow agents/),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Run now" })).toBeEnabled();
  },
});

export const WaitingForAgent = meta.story({
  beforeEach() {
    const previous = useAgents.getState();
    useAgents.setState({
      all: previous.all.map((a) => (a.id === "claude" ? { ...a, enabled: false } : a)),
    });
    const nextRunAt = Date.now() - 60_000;
    useChats.setState({ schedules: [{ ...task, nextRunAt }] });
    spyOn(Date, "now").mockReturnValue(nextRunAt - 100);
    return () => useAgents.setState(previous, true);
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/^Next · /)).toBeVisible();
    // An open page must notice the due time without an update from the server.
    spyOn(Date, "now").mockRestore();
    await expect(
      await canvas.findByText(/^Waiting for Claude Code · due /, {}, { timeout: 5000 }),
    ).toBeVisible();
    await expect(canvas.queryByText(/^Waiting to start/)).toBeNull();
  },
});

export const WeeklyTask = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByText("Claude Code")).toBeVisible();
    await expect(canvas.queryByRole("checkbox", { name: /Workspace tools/ })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Pause" }));
    await expect(args.request).toHaveBeenCalledWith({
      type: "setScheduleEnabled",
      id: task.id,
      revision: "r1",
      enabled: false,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Delete" }));
    await expect(canvas.getByRole("button", { name: "Confirm deletion" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(
      canvas.queryByRole("button", { name: "Confirm deletion" }),
    ).not.toBeInTheDocument();
    await expect(args.request).toHaveBeenCalledOnce();
  },
});
export const RunHistory = meta.story({
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(task.spec.name)).toBeVisible();
    const previous = useChats.getState().threads.example!;
    const started = Date.now() - 60000;
    useChats.setState({
      schedules: [{ ...task, lastThreadId: "latest", lastRunAt: started }],
      threads: {
        example: previous,
        latest: {
          ...previous,
          id: "latest",
          scheduleId: task.id,
          scheduleStatus: "completed",
          scheduleStartedAt: started,
        },
        prior: {
          ...previous,
          id: "prior",
          scheduleId: task.id,
          scheduleStatus: "failed",
          scheduleStartedAt: started - 86400000,
        },
      },
    });
    await expect(await canvas.findByRole("button", { name: /Last run · completed/ })).toBeVisible();
    await userEvent.click(canvas.getByText("Earlier runs (1)"));
    await expect(canvas.getByRole("button", { name: /· failed/ })).toBeVisible();
  },
});
export const EditTask = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit" }));
    await expect(canvas.getByLabelText("Project")).toBeDisabled();
    await expect(canvas.getByLabelText("Prompt")).toHaveValue(task.spec.prompt);
    await userEvent.click(canvas.getByRole("button", { name: "Sun" }));
    const save = canvas.getByRole("button", { name: "Save changes" });
    useChats.setState({ projects: [] });
    await expect(
      await canvas.findByRole("option", { name: root + " (unavailable)" }),
    ).toBeDisabled();
    await expect(save).toBeDisabled();
    useChats.setState({ projects: [root] });
    await canvas.findByRole("option", { name: /^trails / });
    await userEvent.click(save);
    await expect(args.request).toHaveBeenCalledWith({
      type: "updateSchedule",
      id: task.id,
      revision: "r1",
      spec: { ...task.spec, timing: { ...task.spec.timing, days: [1, 2, 3, 4, 5, 0] } },
    });
  },
});
export const ProjectDefaults = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    const create = await canvas.findByRole("button", { name: "New task" });
    const linked = "D:/projects/shop-docs";
    const tree = "D:/worktrees/shop-test";
    const { overrides } = usePreferences.getState();
    const previous = useModelPreviews.getState();
    const options = [
      {
        id: "model",
        name: "Model",
        value: "small",
        boolean: false,
        choices: [{ id: "small", name: "Small" }],
      },
    ];
    useModelPreviews.setState({
      data: {
        workspace: linked,
        providers: {
          claude: { revision: null, options },
          codex: { revision: "outdated", options },
        },
      },
    });

    try {
      usePreferences.setState({ overrides: { [root]: "codex", [tree]: "claude" } });
      useChats.setState({
        projects: [root, linked, tree],
        projectFolders: [
          { root, kind: "external", id: "shop", name: "Shop", primary: true },
          { root: linked, kind: "linked", id: "shop", name: "Shop", primary: false },
          { root: tree, kind: "worktree", id: "shop", name: "Shop", primary: false },
        ],
        threads: { example: { ...useChats.getState().threads.example!, workspace: linked } },
      });
      await userEvent.click(create);
      await expect(canvas.getByLabelText("Project")).toHaveValue(linked);
      await expect(canvas.getByLabelText("Agent")).toHaveValue("codex");
      await expect(canvas.queryByRole("option", { name: "Small" })).toBeNull();
      const project = canvas.getByLabelText<HTMLSelectElement>("Project");
      await checked(expect(project).not.toHaveTextContent(tree), {
        roots: Array.from(project.querySelectorAll("option"), (option) => option.value),
      });
      useChats.setState({ automatedWorktrees: [tree] });
      await userEvent.selectOptions(
        project,
        await canvas.findByRole("option", { name: /shop-test/ }),
      );
      await expect(canvas.queryByRole("option", { name: "Small" })).toBeNull();
      await expect(canvas.getByLabelText("Agent")).toHaveValue("claude");
      const name = canvas.getByLabelText("Task name");
      const prompt = canvas.getByLabelText<HTMLTextAreaElement>("Prompt");
      const createTask = canvas.getByRole<HTMLButtonElement>("button", { name: "Create task" });
      await userEvent.type(name, "Test report");
      await userEvent.type(prompt, "Report failed tests");
      await checked(expect(createTask).toBeEnabled(), { available: !createTask.disabled });
      useChats.setState({ automatedWorktrees: [] });
      const unavailable = await canvas.findByRole<HTMLOptionElement>("option", {
        name: tree + " (unavailable)",
      });
      await checked(expect(unavailable).toBeDisabled(), { unavailable: unavailable.disabled });
      await checked(expect(project).toHaveValue(tree), { selected: project.value });
      await checked(expect(createTask).toBeDisabled(), { blocked: createTask.disabled });
      await userEvent.type(name, "{Enter}");
      await checked(expect(args.request).not.toHaveBeenCalled(), {
        requests: mocked(args.request).mock.calls,
      });
      await checked(expect(prompt).toHaveValue("Report failed tests"), { retained: prompt.value });
      useChats.setState({ automatedWorktrees: [tree] });
      await expect(await canvas.findByRole("option", { name: /^Shop .*shop-test/ })).toBeEnabled();
      await checked(expect(createTask).toBeEnabled(), { restored: !createTask.disabled });
      await userEvent.clear(name);
      await userEvent.clear(prompt);
      await userEvent.click(project);
    } finally {
      useModelPreviews.setState(previous, true);
      usePreferences.setState({ overrides });
    }
  },
});

export const NewTask = meta.story({
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("button", { name: "New task" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "New task" }));
    for (const select of canvas.getAllByRole("combobox")) {
      const style = getComputedStyle(select);
      const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      await expect(select.clientHeight - padding).toBeGreaterThanOrEqual(
        parseFloat(style.fontSize),
      );
    }
    const create = canvas.getByRole("button", { name: "Create task" });
    await expect(create).toBeDisabled();
    await userEvent.type(canvas.getByLabelText("Task name"), "Test report");
    await userEvent.type(canvas.getByLabelText("Prompt"), "Report failed tests");
    const interval = canvas.getByRole("button", { name: "At an interval" });
    await userEvent.click(interval);
    await expect(interval).toHaveAttribute("aria-pressed", "true");
    await expect(canvas.getByLabelText("Every (minutes)")).toHaveValue(60);
    await expect(create).toBeEnabled();
  },
});

export const NoProject = meta.story({
  beforeEach() {
    useChats.setState({ projects: [], schedules: [] });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No scheduled tasks yet")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "New task" })).toBeDisabled();
  },
});

export const ActiveRun = meta.story({
  beforeEach() {
    const thread = useChats.getState().threads.example!;
    useChats.setState({
      schedules: [{ ...task, lastThreadId: thread.id, lastRunAt: thread.updated }],
      threads: { example: { ...thread, scheduleId: task.id, waiting: true } },
    });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /Needs approval/ })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Run now" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Pause" })).toBeEnabled();
  },
});

export const DeleteConfirmation = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Delete" }));
    await expect(canvas.getByText(task.spec.name)).toBeVisible();
    await expect(
      canvas.getByText("Delete this schedule? Run history stays in chat."),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Confirm deletion" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(args.request).not.toHaveBeenCalled();
  },
});

export const DeletePending = meta.story({
  args: { request: fn(() => new Promise<void>(() => {})) },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Delete" }));
    const confirm = canvas.getByRole("button", { name: "Confirm deletion" });
    await userEvent.click(confirm);
    await expect(args.request).toHaveBeenCalledExactlyOnceWith({
      type: "deleteSchedule",
      id: task.id,
      revision: task.revision,
    });
    await expect(canvas.getByText(/Run history stays in chat/)).toBeVisible();
    await expect(confirm).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeDisabled();
  },
});

export const SaveRejected = meta.story({
  args: {
    request: fn(async () => {
      throw new Error("The schedule changed in another window.");
    }),
  },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    const prompt = canvas.getByLabelText("Prompt");
    await userEvent.clear(prompt);
    await userEvent.type(prompt, "Summarize the test results.");
    const save = canvas.getByRole("button", { name: "Save changes" });
    await userEvent.click(save);
    await expect(args.request).toHaveBeenCalledExactlyOnceWith({
      type: "updateSchedule",
      id: task.id,
      revision: task.revision,
      spec: { ...task.spec, prompt: "Summarize the test results." },
    });
    const error = await canvas.findByRole("alert");
    await expect(error).toHaveTextContent("The schedule changed in another window.");
    await expect(prompt).toHaveValue("Summarize the test results.");
    await expect(save).toBeEnabled();
    save.scrollIntoView({ block: "center" });
    await expect(save.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      error.getBoundingClientRect().top,
    );
  },
});

export const Paused = meta.story({
  args: {
    request: fn(async () => {
      useChats.setState({
        schedules: [{ ...task, enabled: false, nextRunAt: null, revision: "r2" }],
      });
    }),
  },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Pause" }));
    await expect(args.request).toHaveBeenCalledExactlyOnceWith({
      type: "setScheduleEnabled",
      id: task.id,
      revision: task.revision,
      enabled: false,
    });
    await expect(await canvas.findByText("Paused")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Resume" })).toBeEnabled();
    await expect(canvas.queryByText(/Next ·/)).toBeNull();
  },
});

export const CreatedByAgent = meta.story({
  beforeEach: () =>
    useChats.setState({
      schedules: [
        { ...task, createdBy: { threadId: "example", provider: "claude", pending: false } },
      ],
    }),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/^Created by/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Check tests" })).toBeEnabled();
  },
});

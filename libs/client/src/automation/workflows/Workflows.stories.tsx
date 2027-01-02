import { useLayoutEffect } from "react";
import { expect, fireEvent, fn, spyOn, waitFor, within } from "storybook/test";
import type { Workflow } from "@tuki/protocol";
import preview from "../../../.storybook/preview";
import { Workflows } from "./Workflows";
import { useAgents } from "../../agents/agents";
import { useChats } from "../../chat/store";
import { usePreferences } from "../../preferences/store";
import "../../preferences/preferences.css";

const root = "D:/projects/trails";
const other = "D:/projects/example";
const target = { root, id: "release", revision: "revision" };
const workflow: Workflow = {
  ...target,
  definition: {
    name: "Review a release",
    trigger: { type: "webhook" },
    steps: [
      {
        id: "review",
        run: { type: "agents", agents: [{ provider: "claude", prompt: "Review release notes." }] },
      },
      { id: "publish", run: { type: "approval", question: "Ready to draft a summary?" } },
      {
        id: "summary",
        run: {
          type: "agents",
          agents: [{ provider: "claude", prompt: "Draft a release summary.", inputs: ["review"] }],
        },
      },
    ],
  },
  enabled: false,
  nextRunAt: null,
  pendingDeliveries: [],
  runs: [
    {
      id: "run",
      source: "Manual",
      startedAt: Date.now(),
      status: "waiting",
      steps: [
        {
          id: "review",
          status: "succeeded",
          tasks: [{ threadId: "reviewer", taskId: "receipt", status: "succeeded" }],
        },
        { id: "publish", status: "waiting", tasks: [] },
      ],
    },
  ],
};

const meta = preview.meta({
  title: "Workspace/Workflows",
  component: Workflows,
  beforeEach() {
    const previous = window.tuki;
    Object.assign(window, { tuki: { webhookOrigin: async () => "http://127.0.0.1:4321" } });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  },
  args: { onClose: fn(), request: fn(async () => {}) },
  decorators: [
    function Workspace(Story) {
      useLayoutEffect(() => {
        const previous = useChats.getState();
        useChats.setState({
          projects: [root, other],
          selected: "reviewer",
          threads: {
            reviewer: {
              id: "reviewer",
              workspace: root,
              title: "Release",
              provider: "claude",
              updated: Date.now(),
              draft: "",
            },
          },
          workflows: [workflow],
        });
        return () => useChats.setState(previous, true);
      }, []);
      return (
        <div
          className="prefs prefs-scroll"
          role="region"
          aria-label="Workflows"
          tabIndex={0}
          style={{ display: "block", height: "100vh" }}
        >
          <div className="prefs-body">
            <h1>Workflows</h1>
            <Story />
          </div>
        </div>
      );
    },
  ],
});

export const ReviewGate = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await expect(await canvas.findByText("Ready to draft a summary?")).toBeVisible();
    await expect(canvas.getByText("Signed webhook")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Delete" })).toBeDisabled();
    await expect(canvas.queryByRole("button", { name: "Run now" })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    await expect(args.request).toHaveBeenCalledWith({
      type: "answerWorkflow",
      target,
      runId: "run",
      stepId: "publish",
      approve: true,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Cancel run" }));
    await expect(args.request).toHaveBeenCalledWith({
      type: "cancelWorkflow",
      target,
      runId: "run",
    });
  },
});

export const NoProject = meta.story({
  play: async ({ canvas }) => {
    await canvas.findByText("Ready to draft a summary?");
    useChats.setState({ projects: [], workflows: [] });
    await expect(await canvas.findByText("No workflows yet")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "New workflow" })).toBeDisabled();
  },
});

export const DeleteConfirmation = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await canvas.findByText("Ready to draft a summary?");
    useChats.setState({ workflows: [{ ...workflow, runs: [] }] });
    await expect(await canvas.findByText("No runs yet")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Delete" }));
    await expect(canvas.getByText(/Delete this template and its run history/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Confirm deletion" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(args.request).not.toHaveBeenCalled();
  },
});

export const RejectPending = meta.story({
  args: { request: fn(() => new Promise<void>(() => {})) },
  play: async ({ canvas, userEvent, args }) => {
    const reject = await canvas.findByRole("button", { name: "Reject" });
    await userEvent.click(reject);
    await expect(args.request).toHaveBeenCalledExactlyOnceWith({
      type: "answerWorkflow",
      target,
      runId: "run",
      stepId: "publish",
      approve: false,
    });
    await expect(reject).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Approve" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Cancel run" })).toBeDisabled();
  },
});

export const SavePending = meta.story({
  args: { request: fn(() => new Promise<void>(() => {})) },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Use as template" }));
    const reviewed = canvas.getByRole("checkbox", { name: /reviewed the steps/ });
    await userEvent.click(reviewed);
    const save = canvas.getByRole("button", { name: "Save template" });
    await userEvent.click(save);
    await expect(args.request).toHaveBeenCalledExactlyOnceWith({
      type: "createWorkflow",
      root,
      definition: workflow.definition,
    });
    await expect(reviewed).toBeChecked();
    await expect(reviewed).toBeDisabled();
    await expect(save).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeDisabled();
    const region = canvas.getByRole("region", { name: "Workflows" });
    region.focus();
    await expect(region).toHaveFocus();
    save.scrollIntoView({ block: "nearest" });
  },
});

export const RunHistory = meta.story({
  play: async ({ canvas, userEvent }) => {
    await canvas.findByText("Ready to draft a summary?");
    const run = workflow.runs[0]!;
    useChats.setState({
      workflows: [
        {
          ...workflow,
          enabled: true,
          runs: [
            { ...run, status: "succeeded", steps: [run.steps[0]!] },
            {
              ...run,
              id: "previous",
              status: "failed",
              startedAt: run.startedAt - 60000,
              steps: [],
            },
          ],
        },
      ],
    });
    await userEvent.click(await canvas.findByText("Earlier runs (1)"));
    await expect(canvas.getByText(/Manual · failed/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Run now" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Pause trigger" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Reject" })).toBeNull();
  },
});
const reason =
  "‘Check’ changed since you approved it, or this project is on another branch. Review it in Project actions and choose Allow unattended runs again.";
const pausedWorkflow: Workflow = {
  ...workflow,
  definition: {
    name: "Nightly check",
    trigger: { type: "schedule", timing: { type: "interval", minutes: 60 } },
    steps: [{ id: "check", run: { type: "projectAction", actionId: "check" } }],
  },
  paused: reason,
  runs: [
    {
      id: "stopped",
      source: "Scheduled",
      startedAt: Date.now(),
      status: "interrupted",
      steps: [{ id: "check", status: "interrupted", tasks: [], message: reason }],
    },
  ],
};

export const PausedTrigger = meta.story({
  args: { focus: { workflowId: target.id, runId: "stopped", stepId: "check" } },
  play: async ({ canvas, userEvent, args }) => {
    await canvas.findByRole("region", { name: "Saved workflows" });
    useChats.setState({ workflows: [pausedWorkflow] });
    const notice = await canvas.findByRole("group", { name: "Paused: Nightly check" });
    await expect(notice).toHaveTextContent("Tuki paused this trigger. " + reason);
    await expect(canvas.queryByRole("button", { name: "Enable trigger" })).toBeNull();
    await expect(canvas.getByText(/choose Allow unattended runs for each action/)).toBeVisible();
    await userEvent.click(within(notice).getByRole("button", { name: "Keep paused" }));
    await expect(args.request).toHaveBeenLastCalledWith({
      type: "setWorkflowEnabled",
      target,
      enabled: false,
    });
    await userEvent.click(within(notice).getByRole("button", { name: "Resume trigger" }));
    await expect(args.request).toHaveBeenLastCalledWith({
      type: "setWorkflowEnabled",
      target,
      enabled: true,
    });
  },
});

export const PausedOneTimeRun = meta.story({
  play: async ({ canvas }) => {
    await canvas.findByRole("region", { name: "Saved workflows" });
    const trigger = { type: "schedule", timing: { type: "once", at: 1 } } as const;
    useChats.setState({
      workflows: [{ ...pausedWorkflow, definition: { ...pausedWorkflow.definition, trigger } }],
    });
    const notice = await canvas.findByRole("group", { name: "Paused: Nightly check" });
    await expect(within(notice).queryByRole("button", { name: "Resume trigger" })).toBeNull();
    await expect(within(notice).getByRole("button", { name: "Dismiss" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Run now" })).toBeEnabled();
  },
});

export const EditSaved = meta.story({
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("button", { name: "Edit" })).toBeDisabled();
    useChats.setState({ workflows: [{ ...workflow, runs: [] }] });
    await userEvent.click(await canvas.findByRole("button", { name: "Edit" }));
    await expect(canvas.getByLabelText("Project")).toBeDisabled();
    const save = canvas.getByRole("button", { name: "Save changes" });
    await userEvent.click(canvas.getByRole("checkbox", { name: /reviewed the steps/ }));
    await expect(save).toBeEnabled();
    await userEvent.type(canvas.getByLabelText("Model 1"), "fern");
    await expect(save).toBeDisabled();
  },
});

export const WaitingForPlace = meta.story({
  play: async ({ canvas }) => {
    await canvas.findByRole("region", { name: "Saved workflows" });
    const queuedAt = Date.now() - 60_000;
    const [run] = workflow.runs;
    const runs = [
      {
        ...run!,
        source: "Webhook",
        status: "running" as const,
        queuedAt,
        steps: run!.steps.slice(0, 1),
      },
    ];
    const definition = { ...workflow.definition, trigger: { type: "webhook" as const } };
    useChats.setState({ workflows: [{ ...workflow, enabled: true, definition, runs }] });
    await expect(await canvas.findByText("Waiting for a free place")).toBeVisible();
    await expect(canvas.getByText("Waiting for a free place")).toHaveStyle({
      textTransform: "none",
    });
    await expect(canvas.getByRole("button", { name: "Cancel run" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Edit" })).toBeDisabled();
    useChats.setState({
      workflows: [
        { ...workflow, enabled: true, definition, runs: [{ ...runs[0]!, queuedAt: undefined }] },
      ],
    });
    await expect(await canvas.findByText("running")).toBeVisible();
    await expect(canvas.queryByText("Waiting for a free place")).toBeNull();
    useChats.setState({ workflows: [{ ...workflow, enabled: true, definition, runs }] });
    await expect(await canvas.findByText("Waiting for a free place")).toBeVisible();
  },
});

export const WaitingForAgent = meta.story({
  beforeEach() {
    const previous = useAgents.getState();
    return () => useAgents.setState(previous, true);
  },
  play: async ({ canvas }) => {
    await canvas.findByRole("region", { name: "Saved workflows" });
    const trigger = { type: "schedule", timing: { type: "interval", minutes: 60 } } as const;
    const overdue = {
      ...workflow,
      enabled: true,
      nextRunAt: Date.now() - 60_000,
      definition: { ...workflow.definition, trigger },
      runs: [],
    };
    const clock = spyOn(Date, "now").mockReturnValue(overdue.nextRunAt - 100);
    useChats.setState({ workflows: [overdue] });
    await expect(await canvas.findByText(/^Next run · /)).toBeVisible();
    // An open page must notice the due time without an update from the server.
    clock.mockRestore();
    await expect(
      await canvas.findByText(/^Waiting to start · due /, {}, { timeout: 5000 }),
    ).toBeVisible();
    useAgents.setState((state) => ({
      all: state.all.map((a) => (a.id === "claude" ? { ...a, enabled: false } : a)),
    }));
    await expect(await canvas.findByText(/^Waiting for Claude Code · due /)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Edit" })).toBeEnabled();
    await expect(canvas.queryByText(/^Next run/)).toBeNull();
  },
});

export const ReviewedCopy = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Use as template" }));
    const save = canvas.getByRole("button", { name: "Save template" });
    await expect(save).toBeDisabled();
    const review = canvas.getByRole("checkbox", { name: /reviewed the steps/ });
    await userEvent.click(review);
    await expect(save).toBeEnabled();
    await userEvent.selectOptions(canvas.getByLabelText("Project"), other);
    await expect(save).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "JSON" }));
    await expect(canvas.getByLabelText("Template JSON")).toHaveValue(
      JSON.stringify(workflow.definition, null, 2),
    );
    await userEvent.click(canvas.getByRole("checkbox", { name: /reviewed the steps/ }));
    await userEvent.click(save);
    await expect(args.request).toHaveBeenCalledWith({
      type: "createWorkflow",
      root: other,
      definition: workflow.definition,
    });
  },
});

export const ProjectDefaults = meta.story({
  play: async ({ canvas, userEvent }) => {
    const create = await canvas.findByRole("button", { name: "New workflow" });
    const reviewer = useChats.getState().threads.reviewer!;
    const scratch = "D:/scratch/notes";
    const managed = "D:/projects/trails/files";
    const second = "D:/projects/lakes/files";
    useChats.setState({
      projects: [],
      threads: { reviewer: { ...reviewer, workspace: scratch } },
      workflows: [],
    });
    await waitFor(() => expect(create).toBeDisabled());
    const { overrides } = usePreferences.getState();
    const { all } = useAgents.getState();
    try {
      usePreferences.setState({ overrides: { [managed]: "codex" } });
      useChats.setState({
        projects: [managed, other, second],
        projectFolders: [
          { root: scratch, kind: "scratch", id: null, name: "No Project", primary: false },
          { root: managed, kind: "managed", id: "trails", name: "Trails", primary: true },
          { root: other, kind: "linked", id: "trails", name: "Trails", primary: false },
          { root: second, kind: "managed", id: "lakes", name: "Lakes", primary: true },
        ],
      });
      await waitFor(() => expect(create).toBeEnabled());
      await userEvent.click(create);
      const project = canvas.getByLabelText("Project");
      await expect(project).toHaveValue(managed);
      await expect(project).toHaveTextContent("Trails — " + managed);
      await expect(project).toHaveTextContent("Lakes — " + second);
      await expect(project).not.toHaveTextContent(scratch);
      await userEvent.selectOptions(project, other);
      await userEvent.click(canvas.getByRole("button", { name: "Add agents" }));
      await expect(canvas.getByLabelText("Agent 1")).toHaveValue("codex");
      await userEvent.click(canvas.getByRole("button", { name: "Add parallel agent" }));
      await expect(canvas.getByLabelText("Agent 2")).toHaveValue("codex");
      useAgents.setState({
        all: all.map((a) => (a.id === "codex" ? { ...a, enabled: false } : a)),
      });
      await userEvent.click(canvas.getByRole("button", { name: "Add parallel agent" }));
      await expect(canvas.getByLabelText("Agent 3")).toHaveValue("claude");
      await expect(canvas.getByLabelText("Agent 1")).toHaveValue("codex");
    } finally {
      useAgents.setState({ all });
      usePreferences.setState({ overrides });
    }
  },
});

export const VisualSteps = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    const button = (name: string) => canvas.getByRole("button", { name });
    await userEvent.click(await canvas.findByRole("button", { name: "New workflow" }));
    const review = canvas.getByRole("checkbox", { name: /reviewed the steps/ });
    await userEvent.click(review);
    await expect(button("Save template")).toBeEnabled();
    const id = canvas.getByLabelText("Step ID");
    await userEvent.clear(id);
    await userEvent.type(id, "summary");
    await expect(canvas.getByRole("alert")).toHaveTextContent(/unique step ID/);
    await expect(button("JSON")).toBeDisabled();
    await expect(button("Save template")).toBeDisabled();
    await userEvent.clear(id);
    await userEvent.type(id, "review-docs");
    await expect(review).not.toBeChecked();
    await expect(button("Remove review-docs")).toBeDisabled();
    await userEvent.selectOptions(canvas.getByLabelText("Agent 1"), "codex");
    await userEvent.clear(canvas.getByLabelText("Prompt 1"));
    await userEvent.type(canvas.getByLabelText("Prompt 1"), "Review the docs.");
    await userEvent.click(button("Add parallel agent"));
    const survivor = canvas.getByLabelText("Prompt 3");
    await userEvent.type(survivor, "Check links.");
    await userEvent.click(button("Remove agent 2"));
    await expect(canvas.getByLabelText("Agent 2")).toHaveFocus();
    await expect(canvas.getByLabelText("Prompt 2")).toBe(survivor);
    await expect(survivor).toHaveValue("Check links.");
    await userEvent.click(button("Remove agent 2"));
    await expect(canvas.getByLabelText("Agent 1")).toHaveFocus();
    await expect(canvas.queryByLabelText("Agent 2")).not.toBeInTheDocument();
    await userEvent.click(button("Add parallel agent"));
    await userEvent.selectOptions(canvas.getByLabelText("Agent 2"), "claude");
    await userEvent.clear(canvas.getByLabelText("Prompt 2"));
    await userEvent.type(canvas.getByLabelText("Prompt 2"), "Check links.");

    await userEvent.click(canvas.getByRole("button", { name: /^summary Agents/ }));
    await expect(button("review-docs")).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(button("Move summary up"));
    await expect(button("Move summary up")).toBeDisabled();
    await expect(button("Move review-docs down")).toBeDisabled();
    await userEvent.click(button("review-docs"));
    await expect(button("Move summary up")).toBeEnabled();
    await userEvent.click(button("review-docs"));
    await expect(button("Move summary up")).toBeDisabled();
    await userEvent.selectOptions(canvas.getByLabelText("Run when"), "always");
    await userEvent.click(review);
    await userEvent.click(button("Save template"));
    await expect(args.request).toHaveBeenCalledWith({
      type: "createWorkflow",
      root,
      definition: expect.objectContaining({
        steps: [
          expect.objectContaining({
            id: "review-docs",
            run: {
              type: "agents",
              agents: [
                { provider: "codex", prompt: "Review the docs." },
                { provider: "claude", prompt: "Check links." },
              ],
            },
          }),
          expect.objectContaining({
            id: "summary",
            when: "always",
            run: { type: "agents", agents: [expect.objectContaining({ inputs: ["review-docs"] })] },
          }),
          expect.objectContaining({ id: "decision" }),
        ],
      }),
    });
  },
});

export const RejectedSave = meta.story({
  args: {
    request: fn(async () => {
      throw new Error("The destination project is no longer open.");
    }),
  },
  play: async ({ canvas, userEvent, args }) => {
    const button = (name: string) => canvas.getByRole("button", { name });
    await userEvent.click(await canvas.findByRole("button", { name: "New workflow" }));
    await userEvent.click(button("Add project action"));
    await userEvent.clear(canvas.getByLabelText("Action ID"));
    await userEvent.type(canvas.getByLabelText("Action ID"), "verify");
    await userEvent.click(button("Add approval"));
    await userEvent.selectOptions(canvas.getByLabelText("Run when"), "failure");
    const question = canvas.getByLabelText("Approval question");
    await userEvent.clear(question);
    await userEvent.type(question, "Investigate the failure?");
    await userEvent.click(canvas.getByRole("checkbox", { name: /reviewed the steps/ }));
    await userEvent.click(button("Save template"));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(/no longer open/);
    await expect(args.request).toHaveBeenCalledTimes(1);
    await expect(canvas.getByLabelText("Approval question")).toHaveValue(
      "Investigate the failure?",
    );
    await expect(canvas.getByLabelText("Run when")).toHaveValue("failure");
    await userEvent.click(canvas.getByRole("button", { name: /^action Project action/ }));
    await expect(canvas.getByLabelText("Action ID")).toHaveValue("verify");
  },
});

export const InvalidImport = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Use as template" }));
    await userEvent.click(canvas.getByRole("button", { name: "JSON" }));
    const text = canvas.getByLabelText("Template JSON");
    await userEvent.click(canvas.getByRole("checkbox", { name: /reviewed the steps/ }));
    await fireEvent.change(text, { target: { value: "{" } });
    await expect(await canvas.findByRole("alert")).toHaveTextContent(/JSON syntax/i);
    await expect(text).toHaveValue("{");
    await expect(canvas.getByRole("button", { name: "Save template" })).toBeDisabled();
    const unsupported = JSON.stringify({ ...workflow.definition, unknownOption: true });
    await fireEvent.change(text, { target: { value: unsupported } });
    await expect(canvas.getByRole("button", { name: "Visual" })).toBeDisabled();
    await expect(await canvas.findByRole("alert")).toHaveTextContent(/unsupported fields/i);
    await expect(text).toHaveValue(unsupported);
    await expect(canvas.getByRole("button", { name: "Save template" })).toBeDisabled();
    await expect(canvas.getByRole("checkbox", { name: /reviewed the steps/ })).not.toBeChecked();
    await userEvent.click(canvas.getByRole("button", { name: "Discard JSON edits" }));
    await userEvent.click(
      await within(document.body).findByRole("button", { name: "Discard changes" }),
    );
    await expect(canvas.getByLabelText("Workflow name")).toHaveValue(workflow.definition.name);
    await expect(canvas.getByRole("button", { name: "Save template" })).toBeDisabled();
    await expect(args.request).not.toHaveBeenCalled();
  },
});

export const InterruptedRun = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await canvas.findByText("Ready to draft a summary?");
    const run = workflow.runs[0]!;
    useChats.setState({
      workflows: [
        {
          ...workflow,
          runs: [
            {
              ...run,
              status: "interrupted",
              steps: [
                {
                  id: "review",
                  status: "interrupted",
                  tasks: [
                    {
                      threadId: "missing",
                      taskId: "expired",
                      status: "interrupted",
                    },
                  ],
                },
              ],
            },
            { ...run, id: "previous", status: "rejected", steps: [] },
          ],
        },
      ],
    });
    await expect(await canvas.findByText(/will not retry/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: /Conversation unavailable/ })).toBeDisabled();
    await expect(canvas.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByText("Earlier runs (1)"));
    await expect(canvas.getByText(/rejected/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Enable trigger" }));
    await expect(args.request).toHaveBeenCalledWith({
      type: "setWorkflowEnabled",
      target,
      enabled: true,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Run now" }));
    await expect(args.request).toHaveBeenCalledWith({ type: "runWorkflow", target });
  },
});

export const ReviewedProjectAction = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await canvas.findByText("Ready to draft a summary?");
    const { all } = useAgents.getState();
    try {
      useAgents.setState({ all: [] });
      const button = (name: string) => canvas.getByRole("button", { name });
      await userEvent.click(button("New workflow"));
      await expect(button("Add agents")).toBeDisabled();
      await userEvent.type(canvas.getByLabelText("Workflow name"), "Build project");
      await userEvent.click(button("Add project action"));
      await userEvent.type(canvas.getByLabelText("Action ID"), "build");
      await userEvent.click(button("JSON"));
      const code = canvas.getByLabelText("Template JSON");
      const draft = (code as HTMLTextAreaElement).value;
      await fireEvent.change(code, { target: { value: JSON.stringify(workflow.definition) } });
      await expect(button("Save template")).toBeDisabled();
      await expect(canvas.getByRole("alert")).toHaveTextContent("Choose an enabled agent");
      await fireEvent.change(code, { target: { value: draft } });
      await userEvent.click(canvas.getByRole("checkbox", { name: /reviewed the steps/ }));
      await userEvent.click(button("Save template"));
      await expect(args.request).toHaveBeenCalledWith({
        type: "createWorkflow",
        root,
        definition: {
          name: "Build project",
          trigger: { type: "manual" },
          steps: [{ id: "action", run: { type: "projectAction", actionId: "build" } }],
        },
      });
    } finally {
      useAgents.setState({ all });
    }
    const check: Workflow = {
      ...workflow,
      definition: {
        name: "Verify the project",
        trigger: { type: "manual" },
        steps: [{ id: "verify", run: { type: "projectAction", actionId: "check" } }],
      },
      runs: [
        {
          ...workflow.runs[0]!,
          status: "interrupted",
          steps: [
            {
              id: "verify",
              status: "interrupted",
              tasks: [],
              message: "Review and trust this action in Project actions.",
            },
          ],
        },
        {
          ...workflow.runs[0]!,
          id: "previous",
          status: "failed",
          steps: [{ id: "verify", status: "failed", tasks: [], exitCode: 7 }],
        },
        {
          ...workflow.runs[0]!,
          id: "first",
          status: "succeeded",
          steps: [{ id: "verify", status: "succeeded", tasks: [], exitCode: 0 }],
        },
      ],
    };
    useChats.setState({ workflows: [check] });
    await expect(await canvas.findByText(/Review and trust this action/)).toBeVisible();
    await expect(canvas.getAllByText("check")[0]!).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByText("Earlier runs (2)"));
    await expect(canvas.getByText("Exit code 7")).toBeVisible();
    await expect(canvas.getByText("Exit code 0")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Use as template" }));
    await expect(canvas.getByLabelText("Action ID")).toHaveValue("check");
    await userEvent.click(canvas.getByRole("button", { name: "JSON" }));
    await userEvent.click(canvas.getByText("Template syntax and trigger examples"));
    await expect(canvas.getByText("Trust command")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Save template" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("checkbox", { name: /reviewed the steps/ }));
    await userEvent.click(canvas.getByRole("button", { name: "Save template" }));
    await expect(args.request).toHaveBeenCalledWith({
      type: "createWorkflow",
      root,
      definition: check.definition,
    });
  },
});

export const ExpiredDeletion = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await canvas.findByText("Ready to draft a summary?");
    useChats.setState({ workflows: [{ ...workflow, runs: [] }] });
    await userEvent.click(await canvas.findByRole("button", { name: "Delete" }));
    await expect(canvas.getByRole("button", { name: "Confirm deletion" })).toBeVisible();
    const revision = "another-viewer-ran-the-workflow";
    useChats.setState({
      workflows: [
        {
          ...workflow,
          revision,
          runs: [{ ...workflow.runs[0]!, status: "succeeded", steps: [] }],
        },
      ],
    });
    await expect(await canvas.findByText("succeeded")).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Confirm deletion" }),
    ).not.toBeInTheDocument();
    await expect(args.request).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Delete" }));
    await userEvent.click(canvas.getByRole("button", { name: "Confirm deletion" }));
    await expect(args.request).toHaveBeenCalledWith({
      type: "deleteWorkflow",
      target: { ...target, revision },
    });
  },
});

export const ExpandedSetup = meta.story({
  play: async ({ canvas, userEvent }) => {
    const setup = await canvas.findByText("Webhook setup");
    setup.closest("article")!.style.width = "340px";
    const project = root + "/release-preparations".repeat(7);
    useChats.setState({ workflows: [{ ...workflow, root: project }] });
    await userEvent.click(setup);
    await expect(
      await canvas.findByText("POST http://127.0.0.1:4321/hooks/workflows/release"),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Generate signing key" })).toBeEnabled();
    await userEvent.click(canvas.getByText("View template (3 steps)"));
    const instructions = canvas.getByText("TUKI_WORKFLOW_KEYS_FILE").closest("p")!;
    for (const paragraph of [instructions, await canvas.findByText(project)]) {
      await expect(paragraph).toBeVisible();
      await expect(paragraph.clientWidth).toBeGreaterThanOrEqual(320);
      await expect(paragraph.clientHeight).toBeGreaterThan(
        2 * parseFloat(getComputedStyle(paragraph).lineHeight),
      );
      await expect(paragraph.scrollHeight).toBeLessThanOrEqual(paragraph.clientHeight + 1);
    }
  },
});

export const ExpiredOneTimeTrigger = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await canvas.findByText("Ready to draft a summary?");
    useChats.setState({
      workflows: [
        {
          ...workflow,
          definition: {
            ...workflow.definition,
            trigger: { type: "schedule", timing: { type: "once", at: Date.now() - 60_000 } },
          },
          runs: [{ ...workflow.runs[0]!, source: "Scheduled", status: "rejected", steps: [] }],
        },
      ],
    });
    await expect(await canvas.findByText("Expired")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Enable trigger" })).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Use as template" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Run now" }));
    await expect(args.request).toHaveBeenCalledWith({ type: "runWorkflow", target });
  },
});

export const HistoricalAgent = meta.story({
  play: async ({ canvas }) => {
    await canvas.findByText("Ready to draft a summary?");
    const child = useChats.getState().threads.reviewer!;
    const run = workflow.runs[0]!;
    const review = run.steps[0]!;
    useChats.setState({
      threads: { reviewer: { ...child, waiting: true } },
      workflows: [
        {
          ...workflow,
          runs: [
            {
              ...run,
              status: "running",
              steps: [
                {
                  ...review,
                  status: "running",
                  tasks: [{ ...review.tasks[0]!, status: "running" }],
                },
              ],
            },
          ],
        },
      ],
    });
    await expect(
      await canvas.findByRole("button", { name: /Claude Code · Needs attention/ }),
    ).toBeVisible();
    // A later turn in the same conversation can use a different provider and ask for permission.
    useChats.setState({
      threads: { reviewer: { ...child, provider: "codex", waiting: true } },
      workflows: [workflow],
    });
    await expect(
      await canvas.findByRole("button", { name: /Claude Code · succeeded/ }),
    ).toBeVisible();
    await expect(canvas.queryByText(/Needs attention/)).not.toBeInTheDocument();
  },
});

import { useLayoutEffect, useState } from "react";
import { expect, fn } from "storybook/test";
import type { Timing, WorkflowDefinition } from "@tuki/protocol";
import preview from "../../../.storybook/preview";
import { useChats } from "../../chat/store";
import { WorkflowEditor } from "./WorkflowEditor";
import { TimingFields, defaultTiming } from "../timing/TimingFields";
import "../../preferences/preferences.css";
import "./workflows.css";

const root = "D:/projects/trails";
const definition: WorkflowDefinition = {
  name: "Review release notes",
  trigger: { type: "manual" },
  steps: [
    {
      id: "review",
      run: {
        type: "agents",
        agents: [
          {
            provider: "claude",
            prompt: "Review the diff for missing release notes. Leave files unchanged.",
          },
        ],
      },
    },
    { id: "verify", run: { type: "projectAction", actionId: "check" } },
    { id: "publish", run: { type: "approval", question: "Send the review for a summary?" } },
    {
      id: "summary",
      run: {
        type: "agents",
        agents: [{ provider: "codex", prompt: "Summarize the findings.", inputs: ["review"] }],
      },
    },
  ],
};
const meta = preview.meta({
  title: "Workspace/Workflow editor",
  component: WorkflowEditor,
  args: {
    initial: { root, definition },
    pending: false,
    error: "",
    cancel: fn(),
    save: fn(),
    clearError: fn(),
  },
  decorators: [
    function Workspace(Story) {
      useLayoutEffect(() => {
        const previous = useChats.getState();
        useChats.setState({ projects: [root] });
        return () => useChats.setState(previous, true);
      }, []);
      return (
        <div className="prefs" style={{ display: "block", height: "100vh", overflow: "auto" }}>
          <div className="prefs-body schedules workflows">
            <Story />
          </div>
        </div>
      );
    },
  ],
});

export const LinkedSteps = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^summary Agents/ }));
    await expect(canvas.getByRole("button", { name: "review" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(canvas.getByRole("button", { name: "Remove review" })).toBeDisabled();
    await expect(canvas.getByLabelText("Prompt 1")).toHaveValue("Summarize the findings.");
  },
});

export const ReplyOrder = meta.story({
  args: {
    initial: {
      root,
      definition: {
        ...definition,
        steps: [
          definition.steps[0]!,
          { ...definition.steps[0]!, id: "links" },
          {
            id: "summary",
            run: {
              type: "agents",
              agents: [
                { provider: "codex", prompt: "Compare.", inputs: ["links", "review", "links"] },
              ],
            },
          },
        ],
      },
    },
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^summary Agents/ }));
    await expect(canvas.getByText("links → review → links")).toBeVisible();
    const links = canvas.getByRole("button", { name: "links" });
    const review = canvas.getByRole("button", { name: "review" });
    await userEvent.click(links);
    await expect(links).toHaveAttribute("aria-pressed", "true");
    await expect(canvas.getByText("review → links")).toBeVisible();
    await userEvent.click(review);
    await userEvent.click(review);
    await expect(canvas.getByText("links → review")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "JSON" }));
    const text = canvas.getByLabelText<HTMLTextAreaElement>("Template JSON");
    await expect(JSON.parse(text.value).steps[2].run.agents[0].inputs).toEqual(["links", "review"]);
  },
});

export const UnavailableAgent = meta.story({
  args: {
    initial: {
      root,
      definition: {
        ...definition,
        steps: [
          {
            id: "review",
            run: {
              type: "agents",
              agents: [{ provider: "registry-example", prompt: "Check links." }],
            },
          },
        ],
      },
    },
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(/enabled agent for step review/)).toBeVisible();
    await expect(canvas.getByRole("checkbox")).toBeDisabled();
    await userEvent.selectOptions(canvas.getByLabelText("Agent 1"), "claude");
    await expect(canvas.getByRole("checkbox")).toBeEnabled();
    await expect(canvas.getByLabelText("Prompt 1")).toHaveValue("Check links.");
  },
});

export const MissingReplies = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(await canvas.findByLabelText("Run when"), "failure");
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      /summary cannot receive replies from review/,
    );
    await userEvent.click(canvas.getByRole("button", { name: /^summary Agents/ }));
    await userEvent.click(canvas.getByRole("button", { name: "review" }));
    await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Remove review" })).toBeEnabled();
  },
});

export const KeyboardOrder = meta.story({
  play: async ({ canvas, userEvent }) => {
    const move = await canvas.findByRole("button", { name: "Move verify down" });
    move.focus();
    await userEvent.keyboard(" ");
    await expect(move).toHaveFocus();
    await userEvent.keyboard(" ");
    await expect(move).toBeDisabled();
    await expect(canvas.getAllByRole("listitem").at(-1)).toContainElement(move);
  },
});

export const DuplicateStep = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    const id = await canvas.findByLabelText("Step ID");
    await userEvent.clear(id);
    await userEvent.type(id, "summary");
    await expect(id).toBeInvalid();
    const error = canvas.getByRole("alert");
    await expect(error).toHaveTextContent("Use a unique step ID");
    await expect(canvas.getByRole("button", { name: "JSON" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Save template" })).toBeDisabled();
    await expect(args.save).not.toHaveBeenCalled();
    error.scrollIntoView({ block: "nearest" });
  },
});

export const EditTriggers = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    const trigger = await canvas.findByLabelText("Trigger");
    await userEvent.selectOptions(trigger, "schedule");
    await userEvent.click(canvas.getByRole("button", { name: "On selected days" }));
    await userEvent.click(canvas.getByRole("button", { name: "Sat" }));
    await expect(canvas.getByRole("button", { name: "Sat" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.selectOptions(trigger, "webhook");
    await expect(canvas.getByText(/signing key on the host/)).toBeVisible();
    await userEvent.selectOptions(trigger, "issueOpened");
    await userEvent.type(canvas.getByLabelText("GitHub repository"), "trails/guide");
    await userEvent.selectOptions(trigger, "pullRequestOpened");
    await userEvent.click(canvas.getByRole("checkbox"));
    await userEvent.click(canvas.getByRole("button", { name: "Save template" }));
    await expect(args.save).toHaveBeenCalledWith(root, {
      ...definition,
      trigger: { type: "github", repo: "trails/guide", event: "pullRequestOpened" },
    });
  },
});

export const ScheduleTiming = meta.story({
  render: function TimingEditor() {
    const [value, setValue] = useState<Timing>(defaultTiming("interval"));
    return (
      <div className="schedule-form">
        <TimingFields value={value} onChange={setValue} />
      </div>
    );
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByLabelText("Every (minutes)")).toHaveValue(60);
    await userEvent.click(canvas.getByRole("button", { name: "Once" }));
    await expect(canvas.getByLabelText("Run at")).toBeRequired();
    await userEvent.click(canvas.getByRole("button", { name: "On selected days" }));
    await userEvent.click(canvas.getByRole("button", { name: "Mon" }));
    await expect(canvas.getByRole("button", { name: "Mon" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  },
});

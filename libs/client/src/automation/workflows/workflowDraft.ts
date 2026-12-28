import type { WorkflowDefinition, WorkflowStep } from "@tuki/protocol";
import { z } from "zod";
import { agentOf } from "../../platform/session.ts";

const utf8 = new TextEncoder();
const stepId = /^[A-Za-z0-9_-]{1,48}$/;
const filled = (value: string) => /\P{White_Space}/u.test(value);
const sized = (limit: number) =>
  z
    .string()
    .refine(
      (value) => filled(value) && utf8.encode(value).length <= limit,
      `Enter text up to ${limit.toLocaleString("en-US")} bytes.`,
    );

const timing = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("once"),
    at: z
      .int("Choose a date and time.")
      .nonnegative()
      .lt(253402300800000, "Choose a year before 10000."),
  }),
  z.strictObject({
    type: z.literal("interval"),
    minutes: z
      .int("Use whole minutes.")
      .min(1, "Choose at least one minute.")
      .max(525600, "Choose an interval of one year or less."),
  }),
  z.strictObject({
    type: z.literal("weekly"),
    time: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, "Choose a time in HH:mm format."),
    days: z.array(z.int().min(0).max(6)).min(1, "Select at least one day.").max(7),
    zone: sized(80),
  }),
]);

const trigger = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("manual") }),
  z.strictObject({ type: z.literal("webhook") }),
  z.strictObject({ type: z.literal("schedule"), timing }),
  z.strictObject({
    type: z.literal("github"),
    repo: z.string().refine((repo) => {
      const parts = repo.split("/");
      return (
        parts.length === 2 &&
        parts.every((part) => /^[A-Za-z0-9_.-]{1,100}$/.test(part) && part !== "." && part !== "..")
      );
    }, "Use the GitHub repository name in owner/repository format."),
    event: z.enum(["issueOpened", "pullRequestOpened"]),
  }),
]);

const agent = z.strictObject({
  provider: z
    .string()
    .refine(
      (id) => ["claude", "codex"].includes(agentOf(id)) || id.startsWith("registry-"),
      "Choose a supported agent.",
    ),
  prompt: sized(16_000),
  model: sized(512).optional(),
  inputs: z
    .array(z.string())
    .max(16)
    .nullish()
    .transform((value) => value ?? undefined),
});

const step = z.strictObject({
  id: z.string().regex(stepId, "Use 1 to 48 letters, digits, underscores or hyphens."),
  when: z
    .enum(["success", "failure", "always"])
    .nullish()
    .transform((value) => value ?? undefined),
  run: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("agents"), agents: z.array(agent).min(1).max(8) }),
    z.strictObject({ type: z.literal("approval"), question: sized(1_000) }),
    z.strictObject({
      type: z.literal("projectAction"),
      actionId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "Use the ID from Project actions."),
    }),
  ]),
});

// An import must not silently drop options the visual editor cannot represent.
// The server still checks live providers, the project origin and command trust.
const definition = z
  .strictObject({
    name: z
      .string()
      .refine(
        (name) => filled(name) && !/\p{Cc}/u.test(name) && [...name].length <= 120,
        "Choose a name up to 120 characters on one line.",
      ),
    trigger,
    steps: z.array(step).min(1, "Add a step.").max(16, "Use up to 16 steps."),
  })
  .superRefine((value, context) => {
    const ids = new Set<string>();
    const sources = new Set<string>();
    for (const [index, { id, run }] of value.steps.entries()) {
      if (ids.has(id)) {
        context.addIssue({
          code: "custom",
          path: ["steps", index, "id"],
          message: "Use a unique step ID.",
        });
      }
      ids.add(id);
      if (run.type !== "agents") continue;
      for (const [i, a] of run.agents.entries()) {
        if (a.inputs?.some((input) => !sources.has(input))) {
          context.addIssue({
            code: "custom",
            path: ["steps", index, "run", "agents", i, "inputs"],
            message: "Choose results from an earlier agent step.",
          });
        }
      }
      sources.add(id);
    }
    if (utf8.encode(JSON.stringify(value)).length > 32_000) {
      context.addIssue({
        code: "custom",
        message: "Shorten the template to 32,000 bytes or less.",
      });
    }
  }) satisfies z.ZodType<WorkflowDefinition>;

function problem(error: z.ZodError) {
  const issue = error.issues[0]!;
  const path = issue.path
    .map((part, i, parts) => {
      if (typeof part === "number") return "";
      const index = parts[i + 1];
      if (typeof index === "number") {
        const item = { steps: "Step", agents: "Agent", days: "Day", inputs: "Input" }[String(part)];
        return `${item} ${index + 1}`;
      }
      return part === "run" ? "" : String(part);
    })
    .filter(Boolean)
    .join(" · ");
  const message =
    issue.code === "unrecognized_keys"
      ? "Remove unsupported fields before switching to the visual editor."
      : issue.message;
  return path ? `${path} · ${message}` : message;
}

export function parseWorkflow(text: string): WorkflowDefinition {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Check the JSON syntax. Use double quotes and remove trailing commas.");
  }
  const result = definition.safeParse(value);
  if (!result.success) throw new Error(problem(result.error));
  return result.data;
}

export function workflowIssue(draft: WorkflowDefinition): string | undefined {
  const result = definition.safeParse(draft);
  if (!result.success) return problem(result.error);
  // A saved one-time workflow can still be opened as a starting point for a new date.
  const { trigger } = draft;
  if (
    trigger.type === "schedule" &&
    trigger.timing.type === "once" &&
    trigger.timing.at <= Date.now()
  ) {
    return "Choose a time in the future.";
  }
}

export function renameStep(steps: WorkflowStep[], index: number, id: string): WorkflowStep[] {
  const original = steps[index];
  if (!original || !stepId.test(id) || steps.some((step) => step.id === id)) return steps;
  return steps.map((step, i) => {
    if (i === index) return { ...step, id };
    const { run } = step;
    if (run.type !== "agents" || i < index) return step;
    const agents = run.agents.map((agent) =>
      agent.inputs?.includes(original.id)
        ? { ...agent, inputs: agent.inputs.map((input) => (input === original.id ? id : input)) }
        : agent,
    );
    return { ...step, run: { ...run, agents } };
  });
}

// A failure is sticky. An on-success agent can never receive replies from
// a failure-only group. Keep older templates editable so the link can be fixed.
export function inputWarning(steps: WorkflowStep[]): string | undefined {
  const failureOnly = new Set<string>();
  for (const { id, when = "success", run } of steps) {
    if (run.type !== "agents") continue;
    if (when === "failure") failureOnly.add(id);
    if (when !== "success") continue;
    for (const agent of run.agents) {
      const source = agent.inputs?.find((input) => failureOnly.has(input));
      if (source) {
        return `${id} cannot receive replies from ${source} because it runs only on failure. Change Run when or unlink ${source}.`;
      }
    }
  }
}

export function canMoveStep(steps: WorkflowStep[], index: number, delta: -1 | 1): boolean {
  const first = Math.min(index, index + delta);
  const before = steps[first];
  const after = steps[first + 1];
  if (!before || !after) return false;
  // Only this adjacent pair would change relative order.
  return (
    after.run.type !== "agents" || !after.run.agents.some((a) => a.inputs?.includes(before.id))
  );
}

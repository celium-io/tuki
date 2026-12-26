import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  WorkflowAgent,
  WorkflowDefinition,
  WorkflowStep,
  WorkflowTrigger,
} from "@tuki/protocol";
import { canMoveStep, parseWorkflow, renameStep, workflowIssue } from "./workflowDraft.ts";

const review = { provider: "claude", prompt: "Review changes." };
const group = (id: string, ...agents: WorkflowAgent[]): WorkflowStep => ({
  id,
  run: { type: "agents", agents },
});
const gate = {
  id: "approve",
  run: { type: "approval", question: "Proceed?" },
} satisfies WorkflowStep;
const command = {
  id: "verify",
  when: "always",
  run: { type: "projectAction", actionId: "run-checks" },
} satisfies WorkflowStep;
const draft: WorkflowDefinition = {
  name: "Review a change",
  trigger: { type: "manual" },
  steps: [
    group("first", review, { provider: "codex", prompt: "Review tests." }),
    group("check", { provider: "registry-example", prompt: "  Check formatting.\n" }),
    group("summary", { ...review, inputs: ["first", "check"] }, { ...review, inputs: ["first"] }),
    gate,
    command,
  ],
};

function expectedIssue(value: WorkflowDefinition) {
  const issue = workflowIssue(value);
  assert.ok(issue, "expected the workflow to fail validation");
  return issue;
}

test("JSON imports preserve every trigger, branch, explicit input and whitespace", () => {
  const triggers: WorkflowTrigger[] = [
    draft.trigger,
    { type: "webhook" },
    { type: "github", repo: "example/release-notes", event: "issueOpened" },
    { type: "github", repo: "example/release-notes", event: "pullRequestOpened" },
    { type: "schedule", timing: { type: "interval", minutes: 525600 } },
    { type: "schedule", timing: { type: "weekly", days: [0, 3, 6], time: "23:59", zone: "UTC" } },
    { type: "schedule", timing: { type: "once", at: Date.now() + 60_000 } },
  ];
  for (const trigger of triggers) {
    for (const when of ["success", "failure", "always"] as const) {
      const value = { ...draft, trigger, steps: [...draft.steps, { ...gate, id: "finish", when }] };
      assert.deepEqual(parseWorkflow(JSON.stringify(value)), value);
      assert.equal(workflowIssue(value), undefined);
    }
  }
});

test("explicit nulls in older JSON templates use the same defaults as omitted options", () => {
  const step = {
    id: "first",
    run: { type: "agents", agents: [{ ...review, inputs: null }] },
    when: null,
  };
  const imported = parseWorkflow(JSON.stringify({ ...draft, steps: [step] }));
  assert.deepEqual(JSON.parse(JSON.stringify(imported.steps)), [group("first", review)]);
});

test("a past one-time trigger can be opened but must be rescheduled before saving", () => {
  const value: WorkflowDefinition = {
    ...draft,
    trigger: { type: "schedule", timing: { type: "once", at: 1 } },
  };
  assert.deepEqual(parseWorkflow(JSON.stringify(value)), value);
  assert.match(expectedIssue(value), /future/);
});

test("identifier and list limits match the host without truncating valid steps", () => {
  const id = "r".repeat(48);
  const actionId = "c".repeat(64);
  const steps = [
    group(id, ...Array(8).fill(review)),
    { ...command, run: { ...command.run, actionId } },
    ...Array.from({ length: 14 }, (_, i) => ({ ...gate, id: "gate-" + i })),
  ];
  const value = { ...draft, steps };
  assert.deepEqual(parseWorkflow(JSON.stringify(value)), value);
  assert.match(expectedIssue({ ...draft, steps: [group(id + "r", review)] }), /Step 1.*48/);
  assert.match(
    expectedIssue({
      ...draft,
      steps: [{ ...command, run: { ...command.run, actionId: actionId + "c" } }],
    }),
    /Step 1.*actionId/,
  );
  assert.match(
    expectedIssue({
      ...draft,
      steps: [
        group("start", review),
        group("last", { ...review, inputs: Array(17).fill("start") }),
      ],
    }),
    /Step 2.*Agent 1.*inputs/,
  );
});

test("malformed or unsupported templates never lose hidden fields on import", () => {
  assert.throws(() => parseWorkflow("{broken"), /JSON syntax/);
  const weekly = { type: "weekly", time: "09:00", days: [1], zone: "UTC" };
  for (const timing of [
    { ...weekly, time: "25:00" },
    { ...weekly, days: [7] },
    { ...weekly, days: [] },
    { ...weekly, zone: "" },
    { ...weekly, command: "hidden" },
    { type: "once", at: -1 },
    { type: "interval", minutes: 0 },
    { type: "interval", minutes: 1.5 },
  ]) {
    assert.throws(
      () => parseWorkflow(JSON.stringify({ ...draft, trigger: { type: "schedule", timing } })),
      /timing/,
    );
  }
  for (const value of [
    null,
    {},
    [],
    { ...draft, name: "line\nbreak" },
    { ...draft, trigger: { type: "webhook", secret: "hidden" } },
    { ...draft, trigger: { type: "github", repo: "../invalid", event: "issueOpened" } },
    { ...draft, steps: [] },
    { ...draft, steps: Array(17).fill(gate) },
    { ...draft, steps: [group("empty")] },
    { ...draft, steps: [group("many", ...Array(9).fill(review))] },
    { ...draft, steps: [{ ...command, run: { ...command.run, command: "never run" } }] },
    { ...draft, steps: [{ ...command, run: { type: "shell", command: "never run" } }] },
    { ...draft, steps: [{ ...gate, when: "sometimes" }] },
    { ...draft, steps: [gate, gate] },
    { ...draft, steps: [group("x", { ...review, provider: "unknown" })] },
    { ...draft, steps: [group("x", { ...review, inputs: ["x"] })] },
    { ...draft, steps: [gate, group("x", { ...review, inputs: ["approve"] })] },
    { ...draft, steps: [group("a", { ...review, inputs: ["later"] }), group("later", review)] },
  ]) {
    assert.throws(() => parseWorkflow(JSON.stringify(value)));
  }
  // Generate unknown fields at every object boundary. Never discard them or echo their content.
  for (const key of ["grant", "__proto__", "secret"]) {
    for (const path of [
      [],
      ["trigger"],
      ["steps", 0],
      ["steps", 0, "run"],
      ["steps", 0, "run", "agents", 0],
    ]) {
      const value = structuredClone(draft);
      let target: unknown = value;
      for (const field of path) {
        assert.ok(target && typeof target === "object");
        target = Reflect.get(target, field);
      }
      assert.ok(target && typeof target === "object");
      Object.defineProperty(target, key, { value: "private example", enumerable: true });
      assert.throws(
        () => parseWorkflow(JSON.stringify(value)),
        (error) =>
          error instanceof Error &&
          /unsupported fields/i.test(error.message) &&
          !error.message.includes("private example"),
      );
    }
  }
});

test("names use code points, but prompt, question and complete template limits use UTF-8 bytes", () => {
  const title = "📝".repeat(120);
  const prompt = "📝".repeat(4000);
  const question = "📝".repeat(250);
  const value: WorkflowDefinition = {
    ...draft,
    name: title,
    steps: [group("ok", { ...review, prompt }), { ...gate, run: { type: "approval", question } }],
  };
  assert.equal(workflowIssue(value), undefined);
  assert.match(expectedIssue({ ...value, name: title + "a" }), /name/);
  assert.match(
    expectedIssue({ ...draft, steps: [group("a", review, { ...review, prompt: prompt + "a" })] }),
    /Step 1.*Agent 2.*prompt.*16,000/,
  );
  assert.match(
    expectedIssue({
      ...draft,
      steps: [{ ...gate, run: { ...gate.run, question: question + "a" } }],
    }),
    /question.*1,000/,
  );
  assert.match(
    expectedIssue({ ...draft, steps: [group("a", { ...review, prompt }, { ...review, prompt })] }),
    /32,000/,
  );
});

test("renaming a step rewrites all references in order and leaves the source intact", () => {
  const original = structuredClone(draft);
  const renamed = renameStep(original.steps, 0, "updated");
  assert.equal(renamed[0]?.id, "updated");
  const summary = renamed[2]?.run;
  assert.equal(summary?.type, "agents");
  assert.deepEqual(summary.agents[0]?.inputs, ["updated", "check"], "renamed workflow inputs");
  assert.deepEqual(summary.agents[1]?.inputs, ["updated"]);
  assert.deepEqual(renamed[1], draft.steps[1]);
  assert.deepEqual(original, draft);
  assert.equal(workflowIssue({ ...draft, steps: renamed }), undefined);
  for (const id of ["", "check", "first", "two words", "x".repeat(49)]) {
    assert.equal(renameStep(original.steps, 0, id), original.steps);
  }
});

test("an adjacent move is safe exactly when each input still follows its source", () => {
  for (let index = 0; index < draft.steps.length; index++) {
    for (const delta of [-1, 1] as const) {
      const steps = [...draft.steps];
      const destination = index + delta;
      const within = destination >= 0 && destination < steps.length;
      if (within) {
        const source = steps[index];
        const neighbor = steps[destination];
        assert.ok(source && neighbor);
        [steps[index], steps[destination]] = [neighbor, source];
      }
      const ordered = steps.every(
        ({ run }, i) =>
          run.type !== "agents" ||
          run.agents.every(
            (a) => a.inputs?.every((id) => steps.findIndex((s) => s.id === id) < i) ?? true,
          ),
      );
      assert.equal(canMoveStep(draft.steps, index, delta), within && ordered);
    }
  }
});

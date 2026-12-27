import type { Entry } from "../model/model";

export type Plan = Extract<Entry, { type: "plan" | "activity" }>;
export type PlanSource = string | Extract<Entry, { type: "work" }>;
export type Step =
  | { plan: Plan; index: number }
  | {
      quote: string;
      index: number;
      source: PlanSource;
    };
export function planLabel(step: Step) {
  return ("quote" in step ? "Plan line " : "Plan step ") + (step.index + 1);
}
export function planQuote(step: Step) {
  return "quote" in step ? step.quote : steps(step.plan)[step.index]!.content;
}
export type PlanComment = Step & { comment: string };

export function steps(plan: Plan) {
  return plan.type === "plan" ? plan.entries : (plan.planEntries ?? []);
}

// A phone can load an earlier page while review is open. Positions stay
// ordered but need not be contiguous after a rewind.
export function planAt(entries: Entry[], position: number) {
  let start = 0;
  let end = entries.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    const entry = entries[middle]!;
    if (entry.position === position) return entry;
    if (entry.position < position) start = middle + 1;
    else end = middle;
  }
}

// ACP replaces the entire checklist and gives no identity to individual steps.
// Keep the original row and order, including duplicate labels. Progress is live.
export function samePlan(original: Plan, current: Entry | undefined) {
  if (original === current) return true;
  if (
    !current ||
    current.type !== original.type ||
    current.threadId !== original.threadId ||
    current.position !== original.position ||
    current.time !== original.time
  )
    return false;
  if (
    current.type === "activity" &&
    (original.type !== "activity" || original.id !== current.id || original.owner !== current.owner)
  )
    return false;
  const before = steps(original);
  const after = steps(current);
  return (
    before.length === after.length &&
    before.every(
      (step, index) =>
        step.content === after[index]?.content && step.priority === after[index]?.priority,
    )
  );
}

export function planFeedback(note: PlanComment) {
  const quote = planQuote(note).replace(/\r\n?|\n/g, "\n> ");
  return planLabel(note) + "\n> " + quote + "\n" + note.comment;
}

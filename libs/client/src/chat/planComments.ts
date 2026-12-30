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

const utf8 = new TextEncoder();
const limit = 32_000;

export function planCommentBudget(step: Step) {
  return limit - utf8.encode(planFeedback({ ...step, comment: "" })).length;
}

export function planCommentError(budget: number, comment: string) {
  if (budget <= 0)
    return "This quote is too long for a comment. Copy your note into the message and refer to the step by number.";
  const excess = utf8.encode(comment).length - budget;
  if (excess > 0)
    return `Shorten this comment by ${excess} ${excess === 1 ? "byte" : "bytes"} to fit with the quote.`;
}

// A lost reply can mean the draft already includes that note. Only the server
// can resolve its receipt. Count just the notes we know it still has to append.
export function planReviewSize(draft: string, notes: (PlanComment & { uncertain?: boolean })[]) {
  let size = utf8.encode(draft).length;
  const errors = notes.map((note) => {
    const budget = planCommentBudget(note);
    if (!note.uncertain) size += (size ? 2 : 0) + limit - budget + utf8.encode(note.comment).length;
    return planCommentError(budget, note.comment);
  });
  const invalid = errors.some(Boolean);
  return { errors, invalid, over: !invalid && size > limit };
}

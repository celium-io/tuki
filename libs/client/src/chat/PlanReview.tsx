import { entryAt } from "../model/transcript.ts";
import * as Dialog from "@radix-ui/react-dialog";
import type { PlanComment as SavedComment } from "@tuki/protocol";
import { MessagesSquare, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { hasWorkspaceCode, useHost } from "../host/host";
import { editSource, usePlanDraft, type PlanReviewDraft } from "../host/UnsavedEdits";
import { shorten } from "../model/activity";
import { CommentForm, useCommentForm } from "./CommentForm";
import { inCurrentSession, type Entry, type Thread } from "./history";
import {
  planFeedback,
  planCommentBudget,
  planCommentError,
  planReviewSize,
  samePlan,
  planQuote,
  planLabel,
  type PlanComment,
  type Step,
} from "./planComments";
import { useChats } from "./state";

const empty: PlanReviewDraft = { notes: [] };
const descriptionLimit = 160;
type Note = PlanReviewDraft["notes"][number];

function removeLabel(note: Step, index: number) {
  const target = "quote" in note ? "plan line" : "step";
  return `Remove comment ${index + 1} on ${target} ${note.index + 1}`;
}

function currentStep(thread: Thread, entries: Entry[], note: PlanComment, requestId?: string) {
  if ("quote" in note) {
    const { source } = note;
    if (typeof source === "string") return source === requestId;
    const current = entryAt(entries, source.position);
    return (
      !!source.planVersion &&
      inCurrentSession(thread, source) &&
      current?.type === "work" &&
      current.planVersion === source.planVersion
    );
  }
  const { plan } = note;
  return (
    !!plan.planVersion &&
    inCurrentSession(thread, plan) &&
    samePlan(plan, entryAt(entries, plan.position))
  );
}

export function usePlanReview(thread: Thread, entries: Entry[], secondary?: boolean) {
  const host = useHost();
  const { id } = thread;
  const [review, write, latestReview] = usePlanDraft(id);
  const { notes, saving, error } = review ?? empty;
  const discard = useCommentForm();
  const [open, setOpen] = useState<Step | Note | "review">();
  const editing = open && open !== "review" && "comment" in open ? open : undefined;
  const budget = open && open !== "review" ? planCommentBudget(open) : 0;
  const [accepted, accept] = useState<string[]>([]);
  const [removal, setRemoval] = useState<{ note: Note; trigger: HTMLButtonElement }>();
  const origin = useRef<HTMLElement | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const selected = useChats((s) => s.selected === id);
  const requestId = useChats((s) => s.chats[id]?.permissions[0]?.requestId);
  const reviewing = open === "review";
  const stale = reviewing
    ? notes.filter((note) => !currentStep(thread, entries, note, requestId))
    : [];
  const removalIndex = removal ? notes.indexOf(removal.note) : -1;
  const confirmed = stale.every((note) => accepted.includes(note.id));
  // The draft patch can arrive before the reply for this batch.
  const size = reviewing && !saving ? planReviewSize(thread.draft, notes) : undefined;
  const blocked = saving || !confirmed || thread.archived || !!size?.invalid || !!size?.over;
  useLayoutEffect(() => {
    if (reviewing && document.activeElement === document.body) title.current?.focus();
  }, [reviewing]);
  useLayoutEffect(() => {
    // Disabling the focused button can leave Tab navigating behind the dialog.
    if (
      blocked &&
      (document.activeElement === document.body || document.activeElement?.matches(":disabled"))
    )
      title.current?.focus();
  }, [blocked]);
  if (!selected || secondary) return {};

  function update(next: PlanReviewDraft, expected = review) {
    write(
      next.notes.length ? { ...next, source: expected?.source ?? editSource(host, id) } : undefined,
      expected,
    );
  }

  function close() {
    setOpen(undefined);
    setRemoval(undefined);
    accept([]);
  }

  async function append() {
    if (blocked || !review || latestReview() !== review) return;
    if (notes.length > 256) {
      update({ notes, error: "Review up to 256 comments at a time." });
      return;
    }
    const comments = notes.map<SavedComment>((note) => {
      const source = "quote" in note ? note.source : note.plan;
      return {
        id: note.id,
        revision: note.revision,
        source: accepted.includes(note.id)
          ? { type: "reviewed" }
          : typeof source === "string"
            ? { type: "pending", id: source }
            : { type: "current", position: source.position, version: source.planVersion! },
        feedback: planFeedback(note),
      };
    });
    const pending = { notes, source: review.source, saving: true };
    write(pending, review);
    function finish(next: PlanReviewDraft) {
      update(next, pending);
    }
    let submitted = false;
    try {
      const draft = host.chats.getState().threads[id]?.draft;
      await host.platform.remote.syncDraft(id);
      if (latestReview() !== pending) return;
      const state = host.chats.getState();
      const current = state.threads[id];
      const latest = state.chats[id]?.entries;
      if (
        state.disconnected ||
        !current ||
        !latest ||
        state.selected !== id ||
        current.archived ||
        current.draft !== draft ||
        current.handoffPosition !== thread.handoffPosition
      ) {
        finish({ notes, error: "Check this thread and its draft before trying again." });
        return;
      }
      if (
        notes.some(
          (note) =>
            !accepted.includes(note.id) &&
            !currentStep(current, latest, note, state.chats[id]?.permissions[0]?.requestId),
        )
      ) {
        finish({ notes });
        return;
      }
      submitted = true;
      await host.platform.remote.request({
        type: "thread",
        threadId: id,
        handoffPosition: current.handoffPosition,
        action: { type: "appendPlanComments", draft: current.draft, comments },
      });
      finish(empty);
      close();
    } catch (cause) {
      const draftLimit = hasWorkspaceCode(cause, "commentDraftLimit");
      const reason = hasWorkspaceCode(cause, "planReviewExpired")
        ? "This review expired. Check your draft and add any missing comments again."
        : hasWorkspaceCode(cause, "planChanged")
          ? "The plan changed. Review the original steps again."
          : draftLimit
            ? "Shorten the draft or remove a comment to fit the message. Check the draft before removing a comment with an unconfirmed save."
            : undefined;
      finish({
        notes: submitted && !reason ? notes.map((note) => ({ ...note, uncertain: true })) : notes,
        draftLimit,
        error:
          reason ??
          "Could not confirm the update. Check your draft before trying again. Your comments are still here.",
      });
    }
  }

  return {
    comment: thread.archived || saving ? undefined : setOpen,
    controls: (
      <>
        {!!notes.length && (
          <button className="ws-review-count plan-review-count" onClick={() => setOpen("review")}>
            <MessagesSquare size={15} /> Review comments ({notes.length})
          </button>
        )}
        {discard.dialog}
        <Dialog.Root
          open={!!open && (!reviewing || !!notes.length)}
          onOpenChange={() => {
            if (removal) setRemoval(undefined);
            else if (!saving) discard.confirm(editing ? () => setOpen("review") : close);
          }}
        >
          {open && (
            <Dialog.Portal>
              <Dialog.Overlay className="shade" />
              <Dialog.Content
                className="dialog ws-confirm ws-review plan-review"
                onOpenAutoFocus={(event) => {
                  origin.current =
                    document.activeElement instanceof HTMLElement ? document.activeElement : null;
                  if (reviewing) {
                    event.preventDefault();
                    title.current?.focus();
                  }
                }}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  if (origin.current?.isConnected) origin.current.focus();
                  else if (host.chats.getState().selected === id)
                    document.getElementById("prompt")?.focus();
                }}
                onKeyDown={(event) => event.stopPropagation()}
                onInteractOutside={(event) => event.preventDefault()}
              >
                <Dialog.Title ref={title} tabIndex={-1}>
                  {reviewing ? "Review comments" : editing ? "Edit comment" : "Add a comment"}
                </Dialog.Title>
                <Dialog.Description>
                  {reviewing
                    ? "Add these quotes and comments to your message. You decide when to send it."
                    : planLabel(open)}
                </Dialog.Description>
                {reviewing ? (
                  <>
                    {size?.over && (
                      <p role="alert">
                        The draft and comments exceed 32,000 bytes. Shorten the draft or edit a
                        comment.
                      </p>
                    )}
                    {notes.map((note, index) => (
                      <div className="ws-review-note" key={note.id}>
                        <button
                          className="ws-action"
                          disabled={saving}
                          aria-label={removeLabel(note, index)}
                          aria-describedby={
                            note.comment.length > descriptionLimit ? note.id + "-excerpt" : note.id
                          }
                          aria-haspopup="dialog"
                          onClick={(event) => setRemoval({ note, trigger: event.currentTarget })}
                        >
                          <Trash2 size={15} />
                        </button>
                        <small>{planLabel(note)}</small>
                        <code dir="auto">{planQuote(note)}</code>
                        {size?.errors[index] && <p role="alert">{size.errors[index]}</p>}
                        {(size?.over || size?.errors[index] || review?.draftLimit) &&
                          !note.uncertain && (
                            <button
                              className="soft-btn plan-comment-edit"
                              aria-label={
                                "Edit comment on " +
                                ("quote" in note ? "plan line " : "step ") +
                                (note.index + 1) +
                                `, comment ${index + 1} of ${notes.length}`
                              }
                              onClick={() => setOpen(note)}
                            >
                              Edit
                            </button>
                          )}
                        {note.comment.length > descriptionLimit && (
                          <span hidden id={note.id + "-excerpt"}>
                            {shorten(note.comment, descriptionLimit)}
                          </span>
                        )}
                        <div id={note.id} className="plan-comment-text" dir="auto">
                          {note.comment}
                        </div>
                        {stale.includes(note) && <p>This plan changed or is no longer visible.</p>}
                      </div>
                    ))}
                    {removal && removalIndex >= 0 && (
                      <Dialog.Root open onOpenChange={() => setRemoval(undefined)}>
                        <Dialog.Portal>
                          <Dialog.Overlay className="shade discard-shade" />
                          <Dialog.Content
                            className="dialog ws-confirm ws-review discard-changes"
                            onCloseAutoFocus={(event) => {
                              event.preventDefault();
                              if (removal.trigger.isConnected) removal.trigger.focus();
                              else title.current?.focus();
                            }}
                          >
                            <Dialog.Title>{removeLabel(removal.note, removalIndex)}?</Dialog.Title>
                            <Dialog.Description hidden>
                              {shorten(removal.note.comment, descriptionLimit)}
                            </Dialog.Description>
                            <code dir="auto">{removal.note.comment}</code>
                            <div className="row">
                              <Dialog.Close className="soft-btn">Keep comment</Dialog.Close>
                              <Dialog.Close
                                className="primary-btn"
                                disabled={saving}
                                onClick={() => {
                                  update({ notes: notes.filter((item) => item !== removal.note) });
                                  if (notes.length === 1) close();
                                }}
                              >
                                Remove comment
                              </Dialog.Close>
                            </div>
                          </Dialog.Content>
                        </Dialog.Portal>
                      </Dialog.Root>
                    )}
                    {!!stale.length && (
                      <label>
                        <input
                          type="checkbox"
                          disabled={saving}
                          checked={confirmed}
                          onChange={(event) =>
                            accept(event.target.checked ? stale.map((note) => note.id) : [])
                          }
                        />
                        Include the original steps from the earlier plan
                      </label>
                    )}
                    {error && <p role="alert">{error}</p>}
                    <div className="row">
                      <Dialog.Close className="soft-btn" disabled={saving}>
                        Back
                      </Dialog.Close>
                      <button
                        className="primary-btn"
                        disabled={blocked}
                        onClick={() => void append()}
                      >
                        {saving ? "Adding…" : "Add to draft"}
                      </button>
                    </div>
                  </>
                ) : (
                  <CommentForm
                    form={discard.form}
                    threadId={id}
                    detail={planLabel(open)}
                    quote={planQuote(open)}
                    initial={editing?.comment}
                    validate={(comment) => planCommentError(budget, comment)}
                    save={(comment) => {
                      if (latestReview() !== review || saving || thread.archived) return false;
                      if (editing) {
                        accept([]);
                        update({
                          notes: notes.map((note) =>
                            note === editing ? { ...note, comment } : note,
                          ),
                        });
                        setOpen("review");
                        return;
                      }
                      const note = {
                        ...open,
                        comment,
                        id: crypto.randomUUID(),
                        revision: thread.planRevision ?? 0,
                      };
                      update({ notes: [...notes, note] });
                      close();
                    }}
                  />
                )}
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </Dialog.Root>
      </>
    ),
  };
}

import { entryAt } from "../model/transcript.ts";
import * as Dialog from "@radix-ui/react-dialog";
import type { PlanComment as SavedComment } from "@tuki/protocol";
import { MessagesSquare, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useHost } from "../host/host";
import { usePlanDraft, type PlanReviewDraft } from "../host/UnsavedEdits";
import { CommentForm, useCommentForm } from "./CommentForm";
import { inCurrentSession, type Entry, type Thread } from "./history";
import {
  planFeedback,
  samePlan,
  planQuote,
  planLabel,
  type PlanComment,
  type Step,
} from "./planComments";
import { useChats } from "./state";

const empty: PlanReviewDraft = { notes: [] };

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
  const [open, setOpen] = useState<Step | "review">();
  const [accepted, accept] = useState<PlanComment[]>([]);
  const origin = useRef<HTMLElement | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const selected = useChats((s) => s.selected === id);
  const requestId = useChats((s) => s.chats[id]?.permissions[0]?.requestId);
  const reviewing = open === "review";
  const stale = reviewing
    ? notes.filter((note) => !currentStep(thread, entries, note, requestId))
    : [];
  const confirmed = stale.every((note) => accepted.includes(note));
  const blocked = saving || !confirmed || thread.archived;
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
    write(next.notes.length ? { ...next, title: thread.title } : undefined, expected);
  }

  function close() {
    setOpen(undefined);
    accept([]);
  }

  async function append() {
    if (!confirmed || !review || review.saving || latestReview() !== review) return;
    if (notes.length > 256) {
      update({ notes, error: "Review up to 256 comments at a time." });
      return;
    }
    const comments = notes.map<SavedComment>((note) => {
      const source = "quote" in note ? note.source : note.plan;
      return {
        id: note.id,
        revision: note.revision,
        source: accepted.includes(note)
          ? { type: "reviewed" }
          : typeof source === "string"
            ? { type: "pending", id: source }
            : { type: "current", position: source.position, version: source.planVersion! },
        feedback: planFeedback(note),
      };
    });
    if (comments.some(({ feedback }) => new TextEncoder().encode(feedback).length > 32000)) {
      update({ notes, error: "Shorten the comment to fit the message." });
      return;
    }
    const pending = { notes, title: thread.title, saving: true };
    write(pending, review);
    function finish(next: PlanReviewDraft) {
      update(next, pending);
    }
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
            !accepted.includes(note) &&
            !currentStep(current, latest, note, state.chats[id]?.permissions[0]?.requestId),
        )
      ) {
        finish({ notes });
        return;
      }
      await host.platform.remote.request({
        type: "thread",
        threadId: id,
        handoffPosition: current.handoffPosition,
        action: { type: "appendPlanComments", draft: current.draft, comments },
      });
      finish(empty);
      close();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      finish({
        notes,
        error: message.startsWith("Plan review expired.")
          ? "This review expired. Check your draft and add any missing comments again."
          : message.startsWith("The plan changed.")
            ? "The plan changed. Review the original steps again."
            : message.includes("32 KB")
              ? "Shorten the draft or remove a comment to fit the message."
              : "Could not confirm the update. Check your draft before trying again. Your comments are still here.",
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
            if (!saving) discard.confirm(close);
          }}
        >
          {open && (
            <Dialog.Portal>
              <Dialog.Overlay className="shade" />
              <Dialog.Content
                className="dialog ws-confirm ws-review plan-review"
                onOpenAutoFocus={() => {
                  origin.current =
                    document.activeElement instanceof HTMLElement ? document.activeElement : null;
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
                  {reviewing ? "Review comments" : "Add a comment"}
                </Dialog.Title>
                <Dialog.Description>
                  {reviewing
                    ? "Add these quotes and comments to your message. You decide when to send it."
                    : planLabel(open)}
                </Dialog.Description>
                {reviewing ? (
                  <>
                    {notes.map((note) => (
                      <div className="ws-review-note" key={note.id}>
                        <button
                          className="ws-action"
                          disabled={saving}
                          aria-label={
                            "Remove comment on " +
                            ("quote" in note ? "plan line " : "step ") +
                            (note.index + 1)
                          }
                          onClick={() => {
                            update({ notes: notes.filter((item) => item !== note) });
                            if (notes.length === 1) close();
                          }}
                        >
                          <Trash2 size={15} />
                        </button>
                        <small>{planLabel(note)}</small>
                        <code dir="auto">{planQuote(note)}</code>
                        <div dir="auto">{note.comment}</div>
                        {stale.includes(note) && <p>This plan changed or is no longer visible.</p>}
                      </div>
                    ))}
                    {!!stale.length && (
                      <label>
                        <input
                          type="checkbox"
                          disabled={saving}
                          checked={confirmed}
                          onChange={(event) => accept(event.target.checked ? stale : [])}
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
                    title={thread.title + " · " + planLabel(open)}
                    quote={planQuote(open)}
                    save={(comment) => {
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

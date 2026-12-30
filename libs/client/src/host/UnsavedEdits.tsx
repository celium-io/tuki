import * as Dialog from "@radix-ui/react-dialog";
import { NotebookPen } from "lucide-react";
import type { PhraseContent, PinnedPhrase } from "@tuki/protocol";
import { planFeedback, type PlanComment } from "../chat/planComments";
import { diffFeedback, type DiffComment } from "../workspace/diffComments";
import { editorDrafts, useDiscard } from "./editorDrafts";
import type { Host } from "./host";

export function gitEditTitle(host: Host, threadId: string, root: string) {
  const title = host.chats.getState().threads[threadId]?.title;
  return title ? title + " · " + root : root;
}

type Note = PlanComment & { id: string; revision: number; uncertain?: boolean };
export type PlanReviewDraft = {
  notes: Note[];
  saving?: boolean;
  error?: string;
  draftLimit?: boolean;
};
export const usePlanDraft = editorDrafts<PlanReviewDraft & { title: string }>();
export const useDiffDraft = editorDrafts<{
  title: string;
  notes: DiffComment[];
  saving?: boolean;
}>();
export const useCommitDraft = editorDrafts<{ title: string; message: string }>();
export const useUnfinishedComment = editorDrafts<{ title: string; text: string }>();
export const usePhraseDraft = editorDrafts<{
  phrase?: PinnedPhrase;
  initial: PhraseContent;
  content: PhraseContent;
  saving?: boolean;
  error?: string;
}>();

// Keep recovery independent of the live thread list and the current Git index.
function Edits({ label }: { label: string }) {
  const commits = useCommitDraft.useAll();
  const plans = usePlanDraft.useAll();
  const diffs = useDiffDraft.useAll();
  const unfinished = useUnfinishedComment.useAll();
  const phrases = usePhraseDraft.useAll();
  const guard = useDiscard(false);
  const edits = [
    ...phrases.map(({ key, value, discard }) => ({
      key: "phrase" + key,
      label: "Pinned phrase",
      title: value.phrase ? "Edit phrase" : "New phrase",
      text: value.content.text,
      discard: value.saving ? undefined : discard,
    })),
    ...unfinished.map(({ key, value, discard }) => ({
      key: "unfinished" + key,
      label: "Unfinished comment",
      ...value,
      discard,
    })),
    ...commits.map(({ key, value, discard }) => ({
      key: "commit" + key,
      label: "Commit message",
      title: value.title,
      text: value.message,
      discard,
    })),
    ...plans.map(({ key, value, discard }) => ({
      key: "plan" + key,
      label: "Plan comments",
      title: value.title,
      text: value.notes.map(planFeedback).join("\n\n"),
      discard: value.saving ? undefined : discard,
    })),
    ...diffs.map(({ key, value, discard }) => ({
      key: "diff" + key,
      label: "Diff comments",
      title: value.title,
      text: diffFeedback(value.notes),
      discard: value.saving ? undefined : discard,
    })),
  ];
  return (
    <Dialog.Content
      className="dialog ws-confirm ws-review"
      onKeyDown={(event) => event.stopPropagation()}
    >
      <Dialog.Title>{label}</Dialog.Title>
      <Dialog.Description>
        These edits are only in this window. Copy any text you want to keep before discarding it.
      </Dialog.Description>
      {edits.map(({ key, label, title, text, discard }) => (
        <div className="ws-review-note" key={key}>
          <label>
            {label} · <bdi>{title}</bdi>
            <textarea readOnly dir="auto" rows={4} value={text} />
          </label>
          <div className="row">
            <button
              className="soft-btn"
              disabled={!discard}
              onClick={() => discard && guard.confirm(discard, true)}
            >
              Discard local copy
            </button>
          </div>
        </div>
      ))}
      <div className="row">
        <Dialog.Close className="primary-btn">Close</Dialog.Close>
      </div>
      {guard.dialog}
    </Dialog.Content>
  );
}

export function UnsavedEdits({ label = "Unsaved edits" }: { label?: string }) {
  const count =
    useCommitDraft.useCount() +
    usePlanDraft.useCount() +
    useDiffDraft.useCount() +
    usePhraseDraft.useCount() +
    useUnfinishedComment.useCount();
  if (!count) return null;
  return (
    <Dialog.Root>
      <Dialog.Trigger className="unsaved-edits">
        <NotebookPen />
        <bdi>{label}</bdi>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Edits label={label} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}

import * as Dialog from "@radix-ui/react-dialog";
import { NotebookPen } from "lucide-react";
import { planFeedback, type PlanComment } from "../chat/planComments";
import { diffFeedback, type DiffComment } from "../workspace/diffComments";
import { editorDrafts, useDiscard } from "./editorDrafts";
import { useChats } from "../chat/state";
import type { RecoveredDraft } from "../model/state";
import { useHost, type Host } from "./host";

function LocalCopy({ copy, position }: { copy: RecoveredDraft; position: string }) {
  const host = useHost();
  const source = useChats((s) => (copy.threadId ? s.threads[copy.threadId]?.title : undefined));
  const current = useChats((s) => s.selected === copy.threadId);
  const guard = useDiscard(true, true);
  return (
    <details className="queued">
      <summary>
        Unsynced text{position} ·{" "}
        {source !== undefined ? <bdi>{source || "New thread"}</bdi> : "Source unavailable"}
      </summary>
      <p>
        {source !== undefined && !current && "This copy is from another conversation. "}
        Check the conversation before copying this text. It may already have been sent.
      </p>
      <pre dir="auto">{copy.text}</pre>
      <button
        type="button"
        className="soft-btn"
        onClick={() => guard.confirm(() => host.platform.remote.dismissRecovered?.(copy.id))}
      >
        Discard local copy
      </button>
      {guard.dialog}
    </details>
  );
}

export function RecoveredDrafts() {
  const copies = useChats((s) => s.recoveredDrafts);
  return copies?.map((copy, index) => (
    <LocalCopy
      key={copy.id}
      copy={copy}
      position={copies.length > 1 ? " " + (index + 1) + " of " + copies.length : ""}
    />
  ));
}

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

// Keep recovery independent of the live thread list and the current Git index.
function Edits({ label }: { label: string }) {
  const commits = useCommitDraft.useAll();
  const plans = usePlanDraft.useAll();
  const diffs = useDiffDraft.useAll();
  const unfinished = useUnfinishedComment.useAll();
  const guard = useDiscard(false);
  const edits = [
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

import * as Dialog from "@radix-ui/react-dialog";
import { NotebookPen } from "lucide-react";
import type { PublishPlan, PhraseContent, PinnedPhrase } from "@tuki/protocol";
import { planFeedback, type PlanComment } from "../chat/planComments";
import { useChats } from "../chat/state";
import type { RecoveredDraft, State } from "../model/state";
import { useProjectLabel } from "../preferences/store";
import { diffFeedback, type DiffComment } from "../workspace/diffComments";
import { editorDrafts, useDiscard } from "./editorDrafts";
import { perHost, useHost, type Host } from "./host";

function LocalCopy({ copy, position }: { copy: RecoveredDraft; position: string }) {
  const host = useHost();
  const currentTitle = (s: State) =>
    !s.disconnected && copy.threadId ? s.threads[copy.threadId]?.title : undefined;
  const source = useChats(currentTitle);
  const current = useChats((s) => s.selected === copy.threadId);
  const title = source === undefined ? "Source unavailable" : displayLabel(source) || "New thread";
  const label = "Unsynced text" + position;
  return (
    <details className="queued">
      <summary>
        {label} · <bdi>{title}</bdi>
      </summary>
      <p>
        {source !== undefined && !current && "This copy is from another conversation. "}
        Check the conversation before copying this text. It may already have been sent.
      </p>
      <pre dir="auto">{copy.text}</pre>
      <DiscardCopy
        key={JSON.stringify([source, position])}
        target={label + " · " + title}
        discard={() => {
          if (currentTitle(host.chats.getState()) === source)
            host.platform.remote.dismissRecovered?.(copy.id);
        }}
      />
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

// Number each local copy once. Removing a neighbour must not renumber the remaining copies.
const copies = perHost(() => ({ next: 1 }));
export function editSource(
  host: Host,
  threadId: string | null,
  detail?: string,
  title = threadId && host.chats.getState().threads[threadId]?.title,
) {
  return {
    threadId,
    title: title || "Untitled thread",
    detail,
    copy: copies(host).next++,
  };
}

type LocalEdit = { source: ReturnType<typeof editSource> };
type Note = PlanComment & { id: string; revision: number; uncertain?: boolean };
export type PlanReviewDraft = {
  notes: Note[];
  saving?: boolean;
  error?: string;
  draftLimit?: boolean;
};
export const usePlanDraft = editorDrafts<PlanReviewDraft & LocalEdit>();
export const useDiffDraft = editorDrafts<
  LocalEdit & {
    notes: DiffComment[];
    saving?: boolean;
  }
>();
export const usePublishDraft = editorDrafts<
  LocalEdit & { plan: PublishPlan; paths: string[]; busy?: boolean; error?: string }
>();
export const useCommitDraft = editorDrafts<LocalEdit & { message: string }>();
export const useUnfinishedComment = editorDrafts<LocalEdit & { text: string }>();
export const useTaskTitleDraft = editorDrafts<LocalEdit & { text: string }>();
export const useRowDraft = editorDrafts<
  LocalEdit & { text: string; pending?: boolean; uncertain?: boolean; error?: string }
>();
export const useHomePrompt = editorDrafts<{
  text: string;
  root: string;
  submission?: { requestId: string; text: string; root: string; refused?: boolean };
  pending?: boolean;
  error?: string;
}>();
export const usePhraseDraft = editorDrafts<{
  phrase?: PinnedPhrase;
  initial: PhraseContent;
  content: PhraseContent;
  saving?: boolean;
  error?: string;
}>();
export type QueueEdit = LocalEdit & {
  id: string;
  revision?: string;
  text: string;
  fileOffsets?: number[];
  saving?: boolean;
};
export const useQueueEdit = editorDrafts<QueueEdit>();
type Destination = { id: string; title: string };
export const useShareNote = editorDrafts<LocalEdit & { text: string; destination: Destination }>();

// A direction override in a name must not reorder the copy number or offline warning.
function displayLabel(value: string) {
  return value.replace(/\p{Bidi_Control}/gu, "");
}

function Edit({
  source,
  destination,
  label,
  text,
  discard,
  multiple,
  heading,
}: {
  source?: LocalEdit["source"];
  destination?: Destination;
  label: string;
  text: string;
  discard?: () => void;
  multiple: boolean;
  heading: string;
}) {
  const host = useHost();
  function currentTitle(state: State) {
    if (!source) return undefined;
    // A new task belongs to the project until the user confirms a destination.
    if (source.threadId === null) return "Started in “" + source.title + "”";
    return state.disconnected ? undefined : state.threads[source.threadId]?.title;
  }
  const title = useChats(currentTitle);
  const currentDestination = (state: State) =>
    !destination || state.disconnected ? undefined : state.threads[destination.id]?.title;
  const recipient = useChats(currentDestination);
  const target = displayLabel(
    [
      label,
      source && (title || "Saved as “" + source.title + "” (source unavailable)"),
      source?.detail,
      destination &&
        "To " +
          (recipient || "saved as “" + destination.title + "” (destination unavailable)") +
          " #" +
          destination.id,
      multiple && source && "Copy " + source.copy,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  return (
    <div className="ws-review-note">
      <label>
        <bdi>{target}</bdi>
        <textarea readOnly dir="auto" rows={4} value={text} />
      </label>
      <DiscardCopy
        key={JSON.stringify([heading, title, recipient, target])}
        target={displayLabel(heading) + " · " + target}
        discard={
          discard &&
          (() => {
            const state = host.chats.getState();
            if (currentTitle(state) === title && currentDestination(state) === recipient) discard();
          })
        }
      />
    </div>
  );
}

function DiscardCopy({ target, discard }: { target: string; discard?: () => void }) {
  const guard = useDiscard(false);
  return (
    <div className="row">
      <button
        type="button"
        className="soft-btn"
        aria-label={"Discard local copy · " + target}
        disabled={!discard}
        onClick={() => discard && guard.confirm(discard, true, target)}
      >
        Discard local copy
      </button>
      {guard.dialog}
    </div>
  );
}

// Keep recovery independent of the live thread list and the current Git index.
function Edits({ label }: { label: string }) {
  const publications = usePublishDraft.useAll();
  const commits = useCommitDraft.useAll();
  const plans = usePlanDraft.useAll();
  const diffs = useDiffDraft.useAll();
  const unfinished = useUnfinishedComment.useAll();
  const phrases = usePhraseDraft.useAll();
  const prompts = useHomePrompt.useAll();
  const replies = useRowDraft.useAll();
  const project = useProjectLabel("distinct");
  const tasks = useTaskTitleDraft.useAll();
  const queued = useQueueEdit.useAll();
  const shares = useShareNote.useAll();
  const edits = [
    ...replies.map(({ key, value, discard }) => ({
      key: "reply" + key,
      label: value.uncertain
        ? "Quick reply · Delivery unconfirmed. Check the conversation."
        : "Quick reply",
      source: value.source,
      text: value.text,
      discard: value.pending ? undefined : discard,
    })),
    ...tasks.map(({ key, value: { source, text }, discard }) => ({
      key: "task" + key,
      label: source.threadId === null ? "New task" : "Task title",
      source: {
        ...source,
        detail: source.detail && "Last reviewed as “" + source.detail + "”",
      },
      text,
      discard,
    })),
    // One Home prompt per host. It has a project choice but no thread yet.
    ...prompts.map(({ key, value, discard }) => ({
      key,
      label: "Home prompt · " + (value.root ? project(value.root) : "No Project"),
      text: value.text,
      discard: value.pending ? undefined : discard,
    })),
    ...phrases.map(({ key, value, discard }) => ({
      key: "phrase" + key,
      label: value.phrase ? "Edit pinned phrase" : "New pinned phrase",
      // Pinned phrases belong to the host and can be resumed in any thread.
      text: value.content.text,
      discard: value.saving ? undefined : discard,
    })),
    ...queued.map(({ key, value, discard }) => ({
      key: "queue" + key,
      label: "Queued message",
      source: value.source,
      text: value.text,
      discard: value.saving ? undefined : discard,
    })),
    ...shares.map(({ key, value, discard }) => ({
      key: "share" + key,
      label: "Message with files",
      ...value,
      discard,
    })),
    ...unfinished.map(({ key, value, discard }) => ({
      key: "unfinished" + key,
      label: "Unfinished comment",
      ...value,
      discard,
    })),
    ...publications.map(({ key, value, discard }) => ({
      key: "publish" + key,
      label: "Pull request",
      source: value.source,
      text: [value.plan.message, value.plan.title, value.plan.body].join("\n\n"),
      discard,
    })),
    ...commits.map(({ key, value, discard }) => ({
      key: "commit" + key,
      label: "Commit message",
      source: value.source,
      text: value.message,
      discard,
    })),
    ...plans.map(({ key, value, discard }) => ({
      key: "plan" + key,
      label: "Plan comments",
      source: value.source,
      text: value.notes.map(planFeedback).join("\n\n"),
      discard: value.saving ? undefined : discard,
    })),
    ...diffs.map(({ key, value, discard }) => ({
      key: "diff" + key,
      label: "Diff comments",
      source: value.source,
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
      {edits.map(({ key, ...edit }) => (
        <Edit key={key} {...edit} multiple={edits.length > 1} heading={label} />
      ))}
      <div className="row">
        <Dialog.Close className="primary-btn">Close</Dialog.Close>
      </div>
    </Dialog.Content>
  );
}

export function UnsavedEdits({ label = "Unsaved edits" }: { label?: string }) {
  const count =
    useTaskTitleDraft.useCount() +
    useHomePrompt.useCount() +
    useRowDraft.useCount() +
    usePublishDraft.useCount() +
    useCommitDraft.useCount() +
    usePlanDraft.useCount() +
    useDiffDraft.useCount() +
    usePhraseDraft.useCount() +
    useQueueEdit.useCount() +
    useShareNote.useCount() +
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

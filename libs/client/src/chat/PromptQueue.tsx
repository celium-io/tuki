import { useViewerPreferences } from "../preferences/store";
import { startingFirstSend } from "../model/state";
import * as Dialog from "@radix-ui/react-dialog";
import { createStore, useStore } from "zustand";
import { ReplyLost } from "../platform/platform";
import {
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ArrowDown, ArrowUp, ArrowUpToLine, ChevronDown, Pencil, X } from "lucide-react";
import type { AttachmentShare, ThreadAction } from "@tuki/protocol";
import type { Thread } from "./history";
import { busy, type Conversation, useChats, useChatActions } from "./store";
import { effortOption, modelName } from "./modelChoices";
import { useEditStart } from "./usePromptEditor";
import { attachmentSize, moveFile } from "./promptText";
import "./prompt-queue.css";
import { perHost, useHost } from "../host/host";
import { editSource, useQueueEdit, useShareNote, type QueueEdit } from "../host/UnsavedEdits";
import { useDiscard } from "../host/editorDrafts";
import { destinationName, ThreadDestination, useDestination } from "./ThreadDestination";

export function useQueueDelivery({ id, draft }: Thread, chat: Conversation, side: boolean) {
  const { messageLinks } = useChatActions();
  const steerWhileBusy = useViewerPreferences((s) => s.steerWhileBusy);
  const steerTurn =
    chat.steerableQueue &&
    chat.steeringTurn &&
    !chat.permissions.length &&
    !side &&
    !chat.images.length &&
    !chat.nextModel &&
    !chat.suggestedDraftId &&
    draft.length <= 32000 &&
    !draft.trimStart().startsWith("/") &&
    !messageLinks(id, draft).length
      ? chat.steeringTurn
      : undefined;
  return { steerTurn, steerWhileBusy };
}

type Queued = Conversation["queue"][number];

function queuedModel(next: NonNullable<Queued["nextModel"]>, options: Conversation["options"]) {
  const name = modelName(
    options.find((o) => o.id === "model"),
    next.model,
  );
  const effort = effortOption(options)?.choices.find((o) => o.id === next.effort);
  return [name, effort?.name ?? next.effort].filter(Boolean).join(" · ");
}

function useCommand(threadId: string) {
  const host = useHost();
  const handoffPosition = useChats((state) => state.threads[threadId]?.handoffPosition);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(action: ThreadAction) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await host.platform.remote.request({ type: "thread", threadId, handoffPosition, action });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setPending(false);
    }
  }
  return { run, pending, error, setError };
}

function fileName(file: NonNullable<Queued["images"]>[number]) {
  return file.name || (file.mimeType.startsWith("image/") ? "Pasted image" : file.mimeType);
}

function QueueFiles({ images }: Pick<Queued, "images">) {
  if (!images?.length) return null;
  return (
    <ul className="queue-files">
      {images.map((file, index) => (
        <li key={index}>
          <bdi>{fileName(file)}</bdi> · {file.mimeType} ·{" "}
          {attachmentSize(file.data, file.stored?.size)}
        </li>
      ))}
    </ul>
  );
}

function revealReview(panel: HTMLDivElement | null) {
  panel?.scrollIntoView({ block: "nearest" });
}

function focusQueueEditor(input: HTMLTextAreaElement | null) {
  if (!input) return;
  input.focus({ preventScroll: true });
  input.scrollIntoView({ block: "center" });
}

// A remote handoff remounts both textareas. Restore the selection after the
// main composer's autofocus only if the outgoing queue editor had focus.
const selections = new WeakMap<QueueEdit, [number, number]>();
function useQueueSelection(inputId: string, edit: QueueEdit | undefined) {
  const currentEdit = useEffectEvent(() => edit);
  useLayoutEffect(() => {
    return () => {
      const draft = currentEdit();
      const input = document.activeElement;
      if (draft && input instanceof HTMLTextAreaElement && input.id === inputId)
        selections.set(draft, [input.selectionStart, input.selectionEnd]);
    };
  }, [inputId]);
  useEffect(() => {
    const draft = currentEdit();
    if (!draft) return;
    const selection = selections.get(draft);
    if (!selection) return;
    selections.delete(draft);
    const input = document.getElementById(inputId) as HTMLTextAreaElement | null;
    focusQueueEditor(input);
    input?.setSelectionRange(...selection);
  }, [inputId]);
}

export function ResumeQueueButton({
  threadId,
  disabled,
  onClick,
}: {
  threadId: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const noteId = useId();
  const destination = useChats((state) => state.chats[threadId]?.resumeHistoryRecipient);
  return (
    <>
      {destination && (
        <span className="queue-handoff" id={noteId}>
          Resuming sends queued messages and conversation history to {destination}.
        </span>
      )}
      <button
        className="soft-btn"
        aria-describedby={destination ? noteId : undefined}
        disabled={disabled}
        onClick={onClick}
      >
        Resume queue
      </button>
    </>
  );
}

export function PromptQueue({ id, chat }: { id: string; chat: Conversation }) {
  const { messageLinks } = useChatActions();
  const host = useHost();
  // One editor per thread. Keep only changed text and its original target across remounts.
  const [opened, setOpened] = useState<QueueEdit>();
  const [draft, write] = useQueueEdit(id);
  const edit = draft ?? opened;
  const [review, setReview] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [clearing, setClearing] = useState<{ id: string; revision: string; count: number }>();
  const inputId = useId();
  useQueueSelection(inputId, draft);
  const replacing = useEditStart(edit && inputId);
  const { run, pending: running, error, setError } = useCommand(id);
  const pending = running || !!draft?.saving;
  const hold = chat.steeringReview;
  const locked = pending || !!chat.applyingModel || !!hold;
  const queue = chat.queue;
  const sending = startingFirstSend(chat);
  if (!queue.length && !edit)
    return error ? (
      <div className="queued" role="alert">
        {error}
        <button className="soft-btn" onClick={() => setError("")}>
          Dismiss
        </button>
      </div>
    ) : null;
  const current = edit && queue.find((item) => item.id === edit.id);
  const changed = !current || current.revision !== edit?.revision;
  const collapsed = queue.length > 3 && !expanded && !edit && !hold;
  const order = queue.map((item) => item.id);
  const first = queue[0]?.delegated ? 1 : 0;
  const showResume = !busy(chat) && !chat.uncertainPrompt && !hold && !!queue.length;
  const clearQueue = !sending && !!queue.length && chat.queueRevision && !first && !hold && (
    <Dialog.Root
      open={clearing?.id === id}
      onOpenChange={(open) =>
        setClearing(open ? { id, revision: chat.queueRevision!, count: queue.length } : undefined)
      }
    >
      <Dialog.Trigger className="text-action queue-toggle" disabled={locked || !!edit}>
        Clear queue
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade approval-shade" />
        <Dialog.Content className="dialog approval-review">
          <Dialog.Title>Clear queue?</Dialog.Title>
          <Dialog.Description>
            {clearing?.revision === chat.queueRevision
              ? "Remove all waiting messages and their files for everyone? The current turn and draft will stay as they are."
              : "The queue changed. Close this dialog and review the messages again."}
          </Dialog.Description>
          <div className="row">
            <Dialog.Close className="soft-btn">Cancel</Dialog.Close>
            <button
              className="soft-btn"
              disabled={locked || clearing?.revision !== chat.queueRevision}
              onClick={() => {
                if (clearing)
                  void run({ type: "clearQueue", revision: clearing.revision }).then(() =>
                    setClearing(undefined),
                  );
              }}
            >
              Remove {clearing?.count} {clearing?.count === 1 ? "message" : "messages"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
  function close() {
    setOpened(undefined);
    write(undefined, draft);
    setError("");
  }
  return (
    <section
      className="queued prompt-queue"
      data-sending={sending || undefined}
      aria-label={sending ? "Sending message" : "Queued messages"}
    >
      {hold && (
        <div className="queue-delivery" role="status">
          {hold.pending ? (
            "Checking delivery. The queue will wait for this turn to finish."
          ) : (
            <>
              <span>
                Delivery of message {queue.findIndex((item) => item.id === hold.id) + 1} is
                uncertain. Check the agent's work before sending it again.
              </span>
              <button
                className="soft-btn"
                disabled={pending}
                onClick={() =>
                  run({ type: "resolveSteering", ticket: hold.ticket, decision: "discard" })
                }
              >
                Remove from queue
              </button>
              <button
                className="soft-btn"
                disabled={pending}
                onClick={() =>
                  run({ type: "resolveSteering", ticket: hold.ticket, decision: "keepPaused" })
                }
              >
                Keep paused
              </button>
            </>
          )}
        </div>
      )}
      {!showResume && clearQueue}
      {queue.length > 3 && !hold && (
        <button
          className="text-action queue-toggle"
          aria-expanded={expanded || !!edit}
          disabled={!!edit}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded || edit ? "Show next only" : "Show all " + queue.length + " queued messages"}
        </button>
      )}
      {queue.map((item, index) => {
        if (collapsed && index > 0) return null;
        const target = { id: item.id, revision: item.revision };
        const move = (beforeId: string | null) =>
          run({ type: "moveQueued", ...target, order, beforeId });
        const disabled = locked || !!edit || item.delegated;
        const model = item.nextModel && queuedModel(item.nextModel, chat.options);
        const open = review === item.id;
        const turn = chat.steerableQueue?.includes(item.id) ? chat.steeringTurn : undefined;
        const files = item.images?.map(fileName).join(", ");
        const suffix =
          queue.length > 1 && !collapsed ? ", " + (index + 1) + (files ? ", " + files : "") : "";
        return (
          <div key={item.id}>
            <div className="row queue-row">
              {!sending && <small>{index + 1}</small>}
              <button
                className="queue-summary"
                aria-label={`Review queued prompt ${index + 1}, ${item.text || "Attachment"}${files ? " " + files : ""}`}
                aria-expanded={open}
                onClick={() => setReview(open ? undefined : item.id)}
              >
                <span dir="auto" title={item.text}>
                  {item.text || "Attachment"}
                </span>{" "}
                {files && <small dir="auto">{files}</small>}
                <ChevronDown />
              </button>
              {model && (
                <small className="queued-model" title={"Model on send: " + model}>
                  {model}
                </small>
              )}
              <div className="queue-actions">
                {!!turn && (
                  <button
                    type="button"
                    className="text-action queue-now"
                    disabled={disabled}
                    aria-label={"Send now" + suffix}
                    onClick={() =>
                      run({
                        type: "steerQueued",
                        turnId: turn,
                        id: item.id,
                        revision: item.revision ?? null,
                      })
                    }
                  >
                    Send now
                  </button>
                )}
                <button
                  className="icon"
                  title="Edit queued prompt"
                  aria-label={"Edit queued prompt" + suffix}
                  disabled={disabled}
                  onClick={() => {
                    setError("");
                    setOpened({
                      source: editSource(host, id),
                      id: item.id,
                      revision: item.revision,
                      text: item.text,
                      fileOffsets: item.fileOffsets,
                    });
                  }}
                >
                  <Pencil />
                </button>
                {queue.length > 1 && (
                  <>
                    <button
                      className="icon"
                      title="Run next"
                      aria-label={"Run next" + suffix}
                      disabled={disabled || index <= first}
                      onClick={() => move(order[first]!)}
                    >
                      <ArrowUpToLine />
                    </button>
                    <button
                      className="icon"
                      title="Move up"
                      aria-label={"Move up" + suffix}
                      disabled={disabled || index <= first}
                      onClick={() => move(order[index - 1]!)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      className="icon"
                      title="Move down"
                      aria-label={"Move down" + suffix}
                      disabled={disabled || index === queue.length - 1}
                      onClick={() => move(order[index + 2] ?? null)}
                    >
                      <ArrowDown />
                    </button>
                  </>
                )}
                <button
                  className="icon"
                  title="Remove queued prompt"
                  aria-label={"Remove queued prompt" + suffix}
                  disabled={locked || !!edit}
                  onClick={() => run({ type: "removeQueued", ...target })}
                >
                  <X />
                </button>
              </div>
            </div>
            {open && (
              <div className="queue-details" ref={revealReview}>
                <div dir="auto">{item.text}</div>
                <QueueFiles images={item.images} />
                {busy(chat) && !turn && !hold && (
                  <small>
                    {chat.steeringTurn
                      ? "Only plain text for the current model can be sent now."
                      : "The agent can't take a direction right now. This message will wait."}
                  </small>
                )}
              </div>
            )}
          </div>
        );
      })}
      {edit && (
        <div
          className="queue-edit"
          onKeyDown={(event) => {
            if (event.key === "Escape") event.stopPropagation();
          }}
        >
          <textarea
            ref={opened ? focusQueueEditor : undefined}
            dir="auto"
            id={inputId}
            aria-label="Queued message"
            value={edit.text}
            disabled={locked}
            onChange={(event) => {
              const text = event.target.value;
              const range = { start: replacing.current, caret: event.target.selectionStart };
              replacing.current = undefined;
              const next = {
                ...edit,
                text,
                fileOffsets: edit.fileOffsets?.map((at) => moveFile(edit.text, text, at, range)),
              };
              const clean =
                !changed &&
                current?.text === text &&
                !next.fileOffsets?.some((at, i) => current.fileOffsets?.[i] !== at);
              setOpened(clean ? next : undefined);
              write(clean ? undefined : next, draft);
            }}
          />
          {!changed && <QueueFiles images={current.images} />}
          {changed && (
            <small role="alert">
              This queued message changed or was sent. Copy your edit before closing.
            </small>
          )}
          <div className="row">
            <button
              className="soft-btn"
              disabled={locked || changed || (!edit.text.trim() && !current?.images?.length)}
              onClick={async () => {
                const saving = { ...edit, saving: true };
                write(saving, draft);
                const saved = await run({
                  type: "editQueued",
                  id: edit.id,
                  revision: edit.revision,
                  text: edit.text,
                  links: messageLinks(id, edit.text, edit.fileOffsets),
                  fileOffsets: edit.fileOffsets,
                });
                if (saved) setOpened(undefined);
                write(saved ? undefined : draft, saving);
              }}
            >
              Save edit
            </button>
            <button className="soft-btn" disabled={pending} onClick={close}>
              Cancel edit
            </button>
          </div>
        </div>
      )}
      {error && <small role="alert">{error}</small>}
      {showResume && (
        <ResumeQueueButton
          threadId={id}
          disabled={pending || !!edit}
          onClick={() => {
            if (!chat.queueRevision) {
              setError("Update Tuki on your computer before resuming the queue.");
              return;
            }
            void run({ type: "resumeQueue", revision: chat.queueRevision });
          }}
        />
      )}
      {showResume && clearQueue}
    </section>
  );
}

export function shareTargets(thread: Thread, threads: Record<string, Thread>) {
  return Object.values(threads).filter(
    (other) =>
      other.id !== thread.id &&
      other.workspace === thread.workspace &&
      !other.archived &&
      !other.sideChat &&
      !other.worktreeProposal,
  );
}

export function shareKey(thread: Thread, target?: Thread) {
  return JSON.stringify([
    thread.workspace,
    thread.id,
    thread.provider,
    thread.handoffPosition,
    target?.id,
    target?.provider,
    target?.handoffPosition,
  ]);
}

type ShareAction = Extract<ThreadAction, { type: "sendAttachments" }> & { share: AttachmentShare };
type Attempt = {
  action: ShareAction;
  panel: string;
  retireNote: () => void;
  destination: string;
  handoffPosition?: number;
  provider: string;
  supportsReceipts: boolean;
  pending: boolean;
  recovering: boolean;
};

// A viewer can leave and reopen the panel while its reply is in flight.
const shares = perHost(() => createStore<Record<string, Attempt | undefined>>(() => ({})));

export function ShareAttachments({
  thread,
  images,
  files,
  layout,
  reading,
  review,
  close,
}: {
  thread: Thread;
  images: Conversation["images"];
  files: string[];
  layout?: Thread["draftFiles"];
  reading: boolean;
  review: () => void;
  close: (result?: string, returnFocus?: boolean) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const host = useHost();
  const threads = useChats((state) => state.threads);
  const source = threads[thread.id];
  const targets = shareTargets(thread, threads);
  const [error, setError] = useState("");
  const destination = useDestination(targets, () => setError(""));
  const target = destination.selected;
  // Reopen with current files and a fresh choice, even while an earlier share awaits a reply.
  const [note, writeNote, currentNote] = useShareNote(shareKey(thread, target));
  const message = note?.text ?? "";
  function finish() {
    if (currentNote() !== note) return;
    writeNote(undefined, note);
    close();
  }
  const panelId = useId();
  const store = shares(host);
  const attempt = useStore(store, (state) => state[thread.id]);
  const pending = !!attempt?.pending;
  const submitting = pending && attempt.panel === panelId;
  const offline = useChats((state) => state.disconnected);
  const unavailable = !targets.length || !source || source.archived || thread.archived;
  const changed =
    JSON.stringify(layout) !== JSON.stringify(thread.draftFiles) ||
    files.length !== images.length ||
    files.some((file, i) => file !== images[i]?.id);
  const disabled =
    pending || offline || reading || changed || !images.length || unavailable || !target;
  const mounted = useRef<string | undefined>(undefined);
  useEffect(() => {
    mounted.current = thread.id;
    if (store.getState()[thread.id]) panel.current?.focus();
    return () => {
      mounted.current = undefined;
    };
  }, [store, thread.id]);
  function clear(delivered?: Attempt, result?: string) {
    delivered?.retireNote();
    store.setState({ [thread.id]: undefined });
    if (mounted.current === thread.id && panel.current)
      close(result, !result || panel.current.contains(document.activeElement));
  }
  async function send(next: Attempt) {
    if (store.getState()[thread.id]?.pending) return;
    // Keep focus in the panel while the request disables its controls.
    panel.current?.focus();
    setError("");
    store.setState({ [thread.id]: { ...next, pending: true } });
    try {
      await host.platform.remote.request({
        type: "thread",
        threadId: thread.id,
        handoffPosition: next.handoffPosition,
        action: next.action,
      });
    } catch (e) {
      const lost = e instanceof ReplyLost;
      store.setState({
        [thread.id]:
          lost || next.recovering ? { ...next, pending: false, recovering: true } : undefined,
      });
      if (!lost) setError(e instanceof Error ? e.message : String(e));
      return;
    }
    const total = next.action.attachmentIds.length;
    const count = total === 1 ? "1 file" : total + " files";
    clear(
      next,
      next.action.text === null
        ? `Copied ${count} to the draft in ${next.destination}.`
        : `Queued ${count} for ${next.destination}.`,
    );
  }
  const share = (text: string | null) => {
    if (!source || !target || disabled) return;
    return send({
      panel: panelId,
      retireNote: () => writeNote(undefined, note),
      destination: destinationName(targets, target),
      provider: source.provider,
      supportsReceipts: target.lastShare !== undefined,
      handoffPosition: source.handoffPosition,
      pending: true,
      recovering: false,
      action: {
        type: "sendAttachments",
        share: { id: crypto.randomUUID(), revision: (target.lastShare?.revision ?? 0) + 1 },
        attachmentIds: files,
        sourceFiles: layout ?? [],
        targetId: target.id,
        targetTitle: target.title,
        targetProvider: target.provider,
        targetHandoffPosition: target.handoffPosition,
        text,
      },
    });
  };
  const panelProps = {
    ref: panel,
    tabIndex: -1,
    className: "share-panel",
    role: "group",
    "aria-label": "Share files",
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
      event.stopPropagation();
      if (!pending) close();
    },
  };
  if (attempt?.recovering) {
    const { action } = attempt;
    const original = targets.find((item) => item.id === action.targetId);
    const current = threads[action.targetId];
    const saved = current?.lastShare;
    const renamed = current && current.title !== action.targetTitle;
    const identify =
      !original ||
      renamed ||
      targets.some(
        (item) => item.id !== action.targetId && item.title.trim() === action.targetTitle?.trim(),
      );
    const confirmed = saved?.id === action.share.id && saved.revision === action.share.revision;
    const retry =
      !offline &&
      !unavailable &&
      !reading &&
      !changed &&
      attempt.supportsReceipts &&
      saved !== undefined &&
      (saved?.revision ?? 0) + 1 === action.share.revision &&
      original &&
      original.title === action.targetTitle &&
      original.provider === action.targetProvider &&
      original.handoffPosition === action.targetHandoffPosition &&
      source?.provider === attempt.provider &&
      source.handoffPosition === attempt.handoffPosition &&
      JSON.stringify(files) === JSON.stringify(action.attachmentIds) &&
      JSON.stringify(layout ?? []) === JSON.stringify(action.sourceFiles);
    const copy = action.text === null;
    return (
      <div {...panelProps}>
        <small role="status" style={{ overflowWrap: "anywhere" }}>
          <strong>
            {!confirmed && (copy ? "Copy to draft · " : "Send copy · ")}
            <bdi>{action.targetTitle || "Untitled thread"}</bdi>
            {renamed && (
              <>
                {" "}
                (now <bdi>{current.title || "Untitled thread"}</bdi>)
              </>
            )}
            {identify && (
              <>
                {" "}
                · <bdi>#{action.targetId}</bdi>
              </>
            )}
          </strong>
          {" · "}
          {confirmed
            ? copy
              ? "Files copied to draft."
              : "Files accepted. Check the queue or conversation."
            : offline
              ? "Connection lost. Waiting to check delivery…"
              : retry
                ? "Delivery unconfirmed. You can retry this share safely."
                : "Delivery unconfirmed. Check the destination before sharing again."}
        </small>
        {action.text && (
          <input aria-label="Message with files" dir="auto" value={action.text} readOnly />
        )}
        <div className="row">
          {retry && (
            <button className="soft-btn" disabled={pending} onClick={() => send(attempt)}>
              {copy ? "Retry copy to draft" : "Retry send"}
            </button>
          )}
          {!offline && (
            <button
              className="soft-btn"
              disabled={pending}
              onClick={() => clear(confirmed ? attempt : undefined)}
            >
              {confirmed ? "Done" : "I checked the destination"}
            </button>
          )}
          {!confirmed && (
            <button
              className="icon"
              aria-label="Close sharing"
              disabled={pending}
              onClick={() => close()}
            >
              <X />
            </button>
          )}
        </div>
        {error && <small role="alert">{error}</small>}
      </div>
    );
  }
  return (
    <div {...panelProps}>
      <ThreadDestination
        label="Destination thread"
        destination={destination}
        disabled={submitting}
        autoFocus={!changed}
      />
      <input
        dir="auto"
        aria-label="Message with files"
        placeholder="Optional message for Send copy"
        value={message}
        disabled={submitting || !target}
        onChange={(e) => {
          if (!target) return;
          const text = e.target.value;
          writeNote(
            text
              ? {
                  source: note?.source ?? editSource(host, thread.id, "#" + thread.id),
                  destination: { id: target.id, title: target.title },
                  text,
                }
              : undefined,
          );
        }}
      />
      <div className="row">
        <button className="soft-btn" disabled={disabled || !!message} onClick={() => share(null)}>
          Copy to draft
        </button>
        <button className="soft-btn" disabled={disabled} onClick={() => share(message.trim())}>
          Send copy
        </button>
        <CancelSharing
          key={JSON.stringify([thread.title, target?.id, target?.title])}
          dirty={!!note}
          pending={pending}
          finish={finish}
        />
      </div>
      {changed && (
        <small role="alert">
          {reading
            ? "Attachments changed. Wait for files to finish loading."
            : images.length
              ? "Attachments changed. Review the files below."
              : "All files removed. Attach files to continue."}
        </small>
      )}
      {changed && !reading && !!images.length && (
        <>
          <QueueFiles images={images} />
          <button
            key={JSON.stringify([images.map((file) => file.id), thread.draftFiles])}
            className="soft-btn"
            disabled={pending}
            onClick={review}
          >
            Use these files
          </button>
        </>
      )}
      {pending && <small role="status">Sharing files…</small>}
      {target && error && <small role="alert">{error}</small>}
    </div>
  );
}

// A rename or a lost destination must dismiss confirmation for the previous selection.
function CancelSharing({
  dirty,
  pending,
  finish,
}: {
  dirty: boolean;
  pending: boolean;
  finish: () => void;
}) {
  const guard = useDiscard(dirty, true);
  return (
    <>
      <button
        className="icon"
        aria-label="Cancel sharing"
        disabled={pending}
        onClick={() => guard.confirm(finish)}
      >
        <X />
      </button>
      {guard.dialog}
    </>
  );
}

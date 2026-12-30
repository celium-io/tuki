import { startingFirstSend } from "../model/state";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpToLine, Pencil, X } from "lucide-react";
import type { ThreadAction } from "@tuki/protocol";
import type { Thread } from "./history";
import { busy, type Conversation, useChats, useChatActions } from "./store";
import { effortOption, modelName } from "./modelChoices";
import { useEditStart } from "./usePromptEditor";
import { moveFile } from "./promptText";
import "./prompt-queue.css";
import { useHost } from "../host/host";
import { useQueueEdit, type QueueEdit } from "../host/UnsavedEdits";
import { ThreadDestination, useDestination } from "./ThreadDestination";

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
  async function run(action: ThreadAction, done?: () => void) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await host.platform.remote.request({ type: "thread", threadId, handoffPosition, action });
      done?.();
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

export function PromptQueue({ id, chat }: { id: string; chat: Conversation }) {
  const { messageLinks, resumeQueue } = useChatActions();
  const host = useHost();
  // One editor per thread. Keep only changed text and its original target across remounts.
  const [opened, setOpened] = useState<QueueEdit>();
  const [draft, write] = useQueueEdit(id);
  const edit = draft ?? opened;
  const [expanded, setExpanded] = useState(false);
  const inputId = useId();
  useQueueSelection(inputId, draft);
  const replacing = useEditStart(edit && inputId);
  const { run, pending: running, error, setError } = useCommand(id);
  const pending = running || !!draft?.saving;
  const locked = pending || !!chat.applyingModel;
  const queue = chat.queue;
  const sending = startingFirstSend(chat);
  if (!queue.length && !edit) return null;
  const current = edit && queue.find((item) => item.id === edit.id);
  const changed = !current || current.revision !== edit?.revision;
  const order = queue.map((item) => item.id);
  const first = queue[0]?.delegated ? 1 : 0;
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
      {queue.length > 3 && (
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
        if (queue.length > 3 && !expanded && !edit && index > 0) return null;
        const target = { id: item.id, revision: item.revision };
        const move = (beforeId: string | null) =>
          run({ type: "moveQueued", ...target, order, beforeId });
        const disabled = locked || !!edit || item.delegated;
        const model = item.nextModel && queuedModel(item.nextModel, chat.options);
        return (
          <div className="row" key={item.id}>
            {!sending && <small>{index + 1}</small>}
            <span dir="auto" title={item.text}>
              {item.text || "Attachment"}
            </span>
            {model && (
              <small className="queued-model" title={"Model on send: " + model}>
                {model}
              </small>
            )}
            {!!item.images?.length && <small>{item.images.length} attached</small>}
            <button
              className="icon"
              title="Edit queued prompt"
              aria-label="Edit queued prompt"
              disabled={disabled}
              onClick={() => {
                setError("");
                setOpened({
                  title: host.chats.getState().threads[id]?.title ?? "New thread",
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
                  aria-label="Run next"
                  disabled={disabled || index <= first}
                  onClick={() => move(order[first]!)}
                >
                  <ArrowUpToLine />
                </button>
                <button
                  className="icon"
                  title="Move up"
                  aria-label="Move up"
                  disabled={disabled || index <= first}
                  onClick={() => move(order[index - 1]!)}
                >
                  <ArrowUp />
                </button>
                <button
                  className="icon"
                  title="Move down"
                  aria-label="Move down"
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
              aria-label="Remove queued prompt"
              disabled={locked || !!edit}
              onClick={() => run({ type: "removeQueued", ...target })}
            >
              <X />
            </button>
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
      {!busy(chat) && !chat.uncertainPrompt && !!queue.length && (
        <button className="soft-btn" disabled={pending || !!edit} onClick={() => resumeQueue(id)}>
          Resume queue
        </button>
      )}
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

export function ShareAttachments({
  thread,
  images,
  files,
  layout,
  reading,
  close,
}: {
  thread: Thread;
  images: Conversation["images"];
  files: string[];
  layout?: Thread["draftFiles"];
  reading: boolean;
  close: () => void;
}) {
  const threads = useChats((state) => state.threads);
  const targets = shareTargets(thread, threads);
  const destination = useDestination(targets);
  const target = destination.selected;
  const [message, setMessage] = useState("");
  const { run, pending, error } = useCommand(thread.id);
  const unavailable = !targets.length || thread.archived;
  const changed =
    JSON.stringify(layout) !== JSON.stringify(thread.draftFiles) ||
    files.length !== images.length ||
    files.some((file, i) => file !== images[i]?.id);
  const disabled = pending || reading || changed || unavailable || !target;
  const share = (text: string | null) => {
    if (!target || disabled) return;
    return run(
      {
        type: "sendAttachments",
        attachmentIds: files,
        sourceFiles: layout ?? [],
        targetId: target.id,
        targetTitle: target.title,
        targetProvider: target.provider,
        targetHandoffPosition: target.handoffPosition,
        text,
      },
      close,
    );
  };
  return (
    <div className="share-panel" role="group" aria-label="Share files">
      <ThreadDestination label="Destination thread" destination={destination} disabled={pending} />
      <input
        dir="auto"
        aria-label="Message with files"
        placeholder="Optional message for Send copy"
        value={message}
        disabled={pending}
        onChange={(e) => setMessage(e.target.value)}
      />
      <div className="row">
        <button className="soft-btn" disabled={disabled || !!message} onClick={() => share(null)}>
          Copy to draft
        </button>
        <button className="soft-btn" disabled={disabled} onClick={() => share(message.trim())}>
          Send copy
        </button>
        <button className="icon" aria-label="Cancel sharing" disabled={pending} onClick={close}>
          <X />
        </button>
      </div>
      {changed && (
        <small role="alert">Attachments changed. Reopen sharing to review the files.</small>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

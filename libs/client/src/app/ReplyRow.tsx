import { Reply, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useChats } from "../chat/state";
import { useHost, requestThread } from "../host/host";
import { editSource, useRowDraft } from "../host/UnsavedEdits";
import type { Thread } from "../model/model";
import { ReplyLost } from "../platform/platform";
import "./reply-row.css";

export function ReplyRow({ thread, children }: { thread: Thread; children: ReactNode }) {
  if (!thread.replyTarget || thread.archived) return children;
  return (
    <Editor key={thread.replyTarget} thread={thread} target={thread.replyTarget}>
      {children}
    </Editor>
  );
}

function Editor({
  thread,
  target,
  children,
}: {
  thread: Thread;
  target: string;
  children: ReactNode;
}) {
  const host = useHost();
  const offline = useChats((s) => s.disconnected);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [draft, write, current] = useRowDraft(JSON.stringify([thread.id, thread.provider, target]));
  const label = thread.replyHint !== undefined ? "Answer" : thread.busy ? "Queue message" : "Reply";
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  async function submit() {
    if (
      offline ||
      !draft ||
      draft.uncertain ||
      draft.pending ||
      !draft.text.trim() ||
      current() !== draft
    )
      return;
    const attempt = { ...draft, pending: true, error: undefined };
    write(attempt, draft);
    try {
      await requestThread(host, thread, {
        type: "quickReply",
        target,
        expectedProvider: thread.provider,
        text: draft.text,
      });
      if (current() === attempt) {
        write(undefined, attempt);
        if (
          document.activeElement?.closest(".row-editor") ===
          trigger.current?.parentElement?.nextElementSibling
        )
          trigger.current?.focus();
        setOpen(false);
      }
    } catch (error) {
      const uncertain = error instanceof ReplyLost;
      write(
        {
          ...draft,
          uncertain,
          error: uncertain
            ? "Delivery unconfirmed. Check the conversation before sending again."
            : String(error),
        },
        attempt,
      );
    }
  }
  return (
    <div className="reply-row">
      <div className="reply-line">
        {children}
        <button
          className="icon reply-toggle"
          type="button"
          ref={trigger}
          aria-expanded={open}
          title={label}
          aria-label={label + " in " + thread.title}
          onClick={() => setOpen(!open)}
        >
          <Reply aria-hidden="true" />
        </button>
      </div>
      {open && (
        <form
          className="row-editor"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
        >
          {thread.replyHint !== undefined && (
            <>
              <strong dir="auto">{thread.rowPreview}</strong>
              <small dir="auto">{thread.replyHint}</small>
            </>
          )}
          <textarea
            dir="auto"
            ref={focusEditor}
            rows={2}
            aria-label={label + " in " + thread.title}
            value={draft?.text ?? ""}
            readOnly={draft?.pending || draft?.uncertain}
            onChange={({ currentTarget: { value } }) =>
              write(
                value
                  ? { source: draft?.source ?? editSource(host, thread.id), text: value }
                  : undefined,
                draft,
              )
            }
          />
          {draft?.error && <small role="alert">{draft.error}</small>}
          {offline && <small role="status">Offline. Wait for reconnection.</small>}
          <div className="row">
            <button type="button" className="icon" aria-label="Close quick reply" onClick={close}>
              <X />
            </button>
            <button
              className="soft-btn"
              disabled={offline || draft?.uncertain || draft?.pending || !draft?.text.trim()}
            >
              {draft?.pending ? "Sending…" : label}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function focusEditor(node: HTMLTextAreaElement | null) {
  node?.focus();
}

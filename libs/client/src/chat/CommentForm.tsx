import * as Dialog from "@radix-ui/react-dialog";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useFormDiscard } from "../host/editorDrafts";
import { useHost } from "../host/host";
import { editSource, useUnfinishedComment } from "../host/UnsavedEdits";

// A wrapped quote can become scrollable when the dialog narrows. Keep short
// quotes out of the tab order and leave initial focus on the editor.
export function focusScrollableQuote(quote: HTMLElement | null) {
  if (!quote) return;
  const observer = new ResizeObserver(() => {
    quote.tabIndex = quote.scrollHeight > quote.clientHeight ? 0 : -1;
  });
  observer.observe(quote);
  return () => observer.disconnect();
}

export function useCommentForm() {
  const guard = useFormDiscard();
  const pending = useRef<string | undefined>(undefined);
  return {
    dialog: guard.dialog,
    form: { ...guard.form, pending },
    confirm: (close: () => void) =>
      guard.confirm(() => {
        pending.current = undefined;
        close();
      }),
  };
}

export function CommentForm({
  form: { pending, ...form },
  threadId,
  detail,
  quote,
  initial,
  validate,
  save,
}: {
  form: ReturnType<typeof useCommentForm>["form"];
  threadId: string;
  detail?: string;
  quote: string;
  initial?: string;
  validate?: (comment: string) => string | undefined;
  save: (comment: string) => void | false;
}) {
  const errorId = useId();
  const [text, setText] = useState(initial ?? "");
  const error = validate?.(text.trim());
  // An expired link can remove the form without asking the reviewer to close it.
  const host = useHost();
  const [identity] = useState(() => ({
    key: crypto.randomUUID(),
    threadId,
    detail,
    title: host.chats.getState().threads[threadId]?.title,
  }));
  const [, recover] = useUnfinishedComment(identity.key);
  useLayoutEffect(
    () => () => {
      if (pending.current) {
        recover({
          source: editSource(host, identity.threadId, identity.detail, identity.title),
          text: pending.current,
        });
        pending.current = undefined;
      }
    },
    [host, identity, pending, recover],
  );
  return (
    <form
      {...form}
      onSubmit={(event) => {
        event.preventDefault();
        const comment = new FormData(event.currentTarget).get("comment")?.toString().trim();
        if (comment && !validate?.(comment) && save(comment) !== false) pending.current = undefined;
      }}
    >
      <code dir="auto" ref={focusScrollableQuote}>
        {quote}
      </code>
      <textarea
        name="comment"
        defaultValue={initial}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (event.ctrlKey || event.metaKey) &&
            !event.nativeEvent.isComposing &&
            event.nativeEvent.keyCode !== 229
          ) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
        aria-label="Comment"
        autoFocus={initial !== undefined && !!validate}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder="What should change?"
        onChange={(event) => {
          const { value } = event.target;
          if (validate) setText(value);
          pending.current = value !== initial && value.trim() ? value : undefined;
          event.target.setCustomValidity(value.trim() ? "" : "Enter a comment.");
        }}
        required
        dir="auto"
        rows={3}
      />
      {error && (
        <p id={errorId} role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <Dialog.Close type="button" className="soft-btn">
          Cancel
        </Dialog.Close>
        <button className="primary-btn" type="submit" disabled={!!error}>
          {initial === undefined ? "Add comment" : "Save comment"}
        </button>
      </div>
    </form>
  );
}

import * as Dialog from "@radix-ui/react-dialog";
import { useLayoutEffect, useRef, useState } from "react";
import { useFormDiscard } from "../host/editorDrafts";
import { useHost } from "../host/host";
import { editSource, useUnfinishedComment } from "../host/UnsavedEdits";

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
  save,
}: {
  form: ReturnType<typeof useCommentForm>["form"];
  threadId: string;
  detail?: string;
  quote: string;
  initial?: string;
  save: (comment: string) => void | false;
}) {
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
        if (comment && save(comment) !== false) pending.current = undefined;
      }}
    >
      <code dir="auto">{quote}</code>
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
        placeholder="What should change?"
        onChange={(event) => {
          const { value } = event.target;
          pending.current = value !== initial && value.trim() ? value : undefined;
          event.target.setCustomValidity(value.trim() ? "" : "Enter a comment.");
        }}
        required
        maxLength={32000}
        dir="auto"
        rows={3}
      />
      <div className="row">
        <Dialog.Close type="button" className="soft-btn">
          Cancel
        </Dialog.Close>
        <button className="primary-btn" type="submit">
          {initial === undefined ? "Add comment" : "Save comment"}
        </button>
      </div>
    </form>
  );
}

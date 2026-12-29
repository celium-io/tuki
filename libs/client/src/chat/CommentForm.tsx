import * as Dialog from "@radix-ui/react-dialog";
import type { useFormDiscard } from "../host/editorDrafts";

export function CommentForm({
  form,
  quote,
  initial,
  save,
}: {
  form: ReturnType<typeof useFormDiscard>["form"];
  quote: string;
  initial?: string;
  save: (comment: string) => void;
}) {
  return (
    <form
      {...form}
      onSubmit={(event) => {
        event.preventDefault();
        const comment = new FormData(event.currentTarget).get("comment")?.toString().trim();
        if (comment) save(comment);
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
        onChange={(event) =>
          event.target.setCustomValidity(event.target.value.trim() ? "" : "Enter a comment.")
        }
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

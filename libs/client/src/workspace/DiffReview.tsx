import { useMemo, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Decoration, WidgetType, EditorView, lineNumbers } from "@codemirror/view";
import type { Text } from "@codemirror/state";
import { MessagesSquare, Pencil, Trash2 } from "lucide-react";
import type { RepositoryTarget } from "@tuki/protocol";
import {
  changedLines,
  patchRows,
  diffFeedback,
  lineLabel,
  sameChange,
  type ChangedLine,
  type DiffComment,
} from "./diffComments";
import { perHost, useHost } from "../host/host";

import { useFormDiscard } from "../host/editorDrafts";

type Comments = { open: (line: ChangedLine) => void; notes: Map<string, DiffComment[]> };
const address = (line: ChangedLine) => line.text[0]! + line.number;

class CommentButton extends WidgetType {
  readonly line: ChangedLine;
  readonly comments: Comments;

  constructor(line: ChangedLine, comments: Comments) {
    super();
    this.line = line;
    this.comments = comments;
  }

  toDOM() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ws-comment";
    button.title = "Comment on " + lineLabel(this.line);
    button.setAttribute("aria-label", button.title);
    const count = this.comments.notes
      .get(address(this.line))
      ?.filter((note) => sameChange(note, this.line)).length;
    if (count) {
      const label = count === 1 ? "1 comment" : count + " comments";
      button.setAttribute("aria-description", label);
      button.title += " - " + label;
    }
    button.onclick = () => this.comments.open(this.line);
    return button;
  }
}

export function patchView(doc: Text, open?: Comments) {
  const { numbers, changes } = patchRows(doc.toString());
  const decorations = changes.flatMap((line) => {
    const from = doc.line(line.row).from;
    const className = line.text.startsWith("+") ? "tok-inserted" : "tok-deleted";
    const row = Decoration.line({ class: className }).range(from);
    return open
      ? [row, Decoration.widget({ widget: new CommentButton(line, open), side: 1 }).range(from)]
      : [row];
  });
  return [
    lineNumbers({ formatNumber: (row) => String(numbers.get(row) ?? "") }),
    EditorView.decorations.of(Decoration.set(decorations)),
  ];
}

// Private to this window until the reviewer chooses Add to draft. Switching
// tools unmounts the panel, so keep unfinished comments with their thread.
const reviewsFor = perHost(() => new Map<string, DiffComment[]>());

export function useDiffReview(
  threadId: string,
  root: string,
  repository: RepositoryTarget | undefined,
  path: string,
  revision: DiffComment["revision"] | undefined,
  added: () => void,
) {
  const host = useHost();
  const reviews = reviewsFor(host);
  const key = JSON.stringify([threadId, root, repository?.id]);
  const [notes, setNotes] = useState<DiffComment[]>(() => reviews.get(key) ?? []);
  const [open, setOpen] = useState<ChangedLine | DiffComment | "review">();
  const editing = open && open !== "review" && "comment" in open ? open : undefined;
  const discard = useFormDiscard();
  const comment = useMemo(() => {
    if (!revision) return undefined;
    const byLine = new Map<string, DiffComment[]>();
    for (const note of notes) {
      if (note.path !== path || note.revision !== revision) continue;
      const key = address(note);
      const group = byLine.get(key);
      if (group) group.push(note);
      else byLine.set(key, [note]);
    }
    return { open: setOpen, notes: byLine };
  }, [notes, path, revision]);
  const [stale, setStale] = useState<Set<DiffComment>>(new Set());
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const mounted = useRef(false);
  const origin = useRef<HTMLElement | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function update(next: DiffComment[]) {
    if (next.length) reviews.set(key, next);
    else reviews.delete(key);
    setNotes(next);
    setError("");
    if (!next.length) setOpen(undefined);
  }

  async function append() {
    const original = host.chats.getState().threads[threadId];
    if (!original) return;
    setChecking(true);
    setError("");
    let saving = false;
    try {
      const outdated = new Set<DiffComment>();
      const files = new Map<string, ChangedLine[]>();
      for (const note of notes) {
        const file = note.revision + ":" + note.path;
        let lines = files.get(file);
        if (!lines) {
          const result = await host.platform.workspace.query(
            root,
            {
              type: "document",
              path: note.path,
              revision: note.revision,
            },
            repository,
          );
          if (!mounted.current) return;
          if (result.type !== "document" || result.path !== note.path) {
            throw new Error("Could not verify the file.");
          }
          lines = changedLines(result.text);
          files.set(file, lines);
        }
        if (!lines.some((line) => sameChange(note, line))) outdated.add(note);
      }
      setStale(outdated);
      if (outdated.size) return;
      const state = host.chats.getState();
      const thread = state.threads[threadId];
      const currentRoot =
        thread && repository
          ? host.preferences
              .getState()
              .trackedRepositories[thread.workspace]?.find((item) => item.id === repository.id)
              ?.path
          : thread?.workspace;
      if (
        state.disconnected ||
        !thread ||
        state.selected !== threadId ||
        thread.archived ||
        currentRoot !== root
      ) {
        setError("Reopen Changes in this thread and try again.");
        return;
      }
      const feedback = diffFeedback(notes, repository ? root.split(/[/\\]/).at(-1) : undefined);
      const draft = original.draft;
      if (new TextEncoder().encode(draft ? draft + "\n\n" + feedback : feedback).length > 32000) {
        setError("Shorten the draft or remove a comment to fit the message.");
        return;
      }
      saving = true;
      await host.platform.remote.request({
        type: "thread",
        threadId,
        handoffPosition: original.handoffPosition,
        action: { type: "appendDiffComments", draft, feedback },
      });
      update([]);
      added();
    } catch {
      setError(
        saving
          ? "Could not confirm the update. Check your draft before trying again. Your comments are still here."
          : "Could not check these files. Your comments are still here. Try again.",
      );
    } finally {
      setChecking(false);
    }
  }

  const review = open === "review";
  return {
    comment,
    controls: (
      <>
        {!!notes.length && (
          <button className="ws-review-count" onClick={() => setOpen("review")}>
            <MessagesSquare size={15} /> Review comments ({notes.length})
          </button>
        )}
        {discard.dialog}
        <Dialog.Root
          open={!!open}
          onOpenChange={() => {
            if (!checking)
              discard.confirm(() => {
                setOpen(editing ? "review" : undefined);
                setError("");
              });
          }}
        >
          {open && (
            <Dialog.Portal>
              <Dialog.Overlay className="shade" />
              <Dialog.Content
                className="dialog ws-confirm ws-review"
                onOpenAutoFocus={() => {
                  origin.current =
                    document.activeElement instanceof HTMLElement ? document.activeElement : null;
                }}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  origin.current?.focus();
                }}
                onKeyDown={(event) => event.stopPropagation()}
                onInteractOutside={(event) => event.preventDefault()}
              >
                <Dialog.Title>
                  {review ? "Review comments" : editing ? "Edit comment" : "Add a comment"}
                </Dialog.Title>
                <Dialog.Description>
                  {review
                    ? "Check the latest diff and append these comments to your message. You decide when to send it."
                    : `${editing?.path ?? path} · ${editing?.revision ?? revision} · ${lineLabel(open)}`}
                </Dialog.Description>
                {review ? (
                  <>
                    {notes.map((note, index) => (
                      <div className="ws-review-note" key={index}>
                        <button
                          className="ws-action"
                          disabled={checking}
                          aria-label={`Remove comment on ${note.path} ${lineLabel(note)}`}
                          onClick={() => update(notes.filter((other) => other !== note))}
                        >
                          <Trash2 size={15} />
                        </button>
                        <button
                          className="ws-action"
                          disabled={checking}
                          aria-label={`Edit comment on ${note.path} ${lineLabel(note)}`}
                          onClick={() => setOpen(note)}
                        >
                          <Pencil size={15} />
                        </button>
                        <small>
                          {note.path} · {note.revision} · {lineLabel(note)}
                        </small>
                        <code>{note.text}</code>
                        <div dir="auto">{note.comment}</div>
                        {stale.has(note) && (
                          <p role="alert">
                            This change is out of date. Remove the comment and review the latest
                            diff.
                          </p>
                        )}
                      </div>
                    ))}
                    {error && <p role="alert">{error}</p>}
                    <div className="row">
                      <Dialog.Close className="soft-btn" disabled={checking}>
                        Back
                      </Dialog.Close>
                      <button
                        className="primary-btn"
                        disabled={checking}
                        onClick={() => void append()}
                      >
                        {checking ? "Checking…" : "Add to draft"}
                      </button>
                    </div>
                  </>
                ) : (
                  <form
                    {...discard.form}
                    onSubmit={(event) => {
                      event.preventDefault();
                      const comment = new FormData(event.currentTarget)
                        .get("comment")
                        ?.toString()
                        .trim();
                      if (!comment) return;
                      if (editing) {
                        const next = { ...editing, comment };
                        if (stale.has(editing))
                          setStale(new Set([...stale].map((n) => (n === editing ? next : n))));
                        update(notes.map((n) => (n === editing ? next : n)));
                        setOpen("review");
                        return;
                      }
                      if (!revision) return;
                      update([...notes, { ...open, path, revision, comment }]);
                      setOpen(undefined);
                    }}
                  >
                    <code>{open.text}</code>
                    <textarea
                      name="comment"
                      defaultValue={editing?.comment}
                      onKeyDown={(event) => {
                        if (
                          event.key === "Enter" &&
                          (event.ctrlKey || event.metaKey) &&
                          !event.nativeEvent.isComposing
                        ) {
                          event.preventDefault();
                          event.currentTarget.form?.requestSubmit();
                        }
                      }}
                      aria-label="Comment"
                      placeholder="What should change?"
                      onChange={(event) =>
                        event.target.setCustomValidity(
                          event.target.value.trim() ? "" : "Enter a comment.",
                        )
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
                        {editing ? "Save comment" : "Add comment"}
                      </button>
                    </div>
                  </form>
                )}
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </Dialog.Root>
      </>
    ),
  };
}

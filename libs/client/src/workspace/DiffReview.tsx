import { useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Decoration, WidgetType, EditorView, lineNumbers } from "@codemirror/view";
import type { Text } from "@codemirror/state";
import { MessagesSquare, Pencil, Trash2 } from "lucide-react";
import type { RepositoryTarget } from "@tuki/protocol";
import {
  changedLines,
  patchRows,
  diffSubmission,
  diffBudget,
  diffSizeError,
  validateDiffComment,
  lineLabel,
  sameChange,
  type ChangedLine,
  type DiffLine,
  type DiffComment,
} from "./diffComments";
import { checkoutDescription, checkoutDestination } from "./checkoutPath";
import { hasWorkspaceCode, useHost } from "../host/host";
import { editSource, useDiffDraft } from "../host/UnsavedEdits";
import { CommentForm, focusScrollableQuote, useCommentForm } from "../chat/CommentForm";
import { useChats } from "../chat/state";
import { shorten } from "../model/activity";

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

const empty: DiffComment[] = [];

function commentTarget(note: DiffComment, index: number) {
  return `comment ${index + 1} on ${note.path} ${lineLabel(note)}`;
}

export function useDiffReview(
  threadId: string,
  root: string,
  repository: RepositoryTarget | undefined,
  path: string,
  revision: DiffComment["revision"] | undefined,
  added: () => void,
) {
  const host = useHost();
  const key = JSON.stringify([threadId, root, repository?.id]);
  const [draft, write, current] = useDiffDraft(key);
  const notes = draft?.notes ?? empty;
  const [open, setOpen] = useState<DiffLine | DiffComment | "review">();
  const editing = open && open !== "review" && "comment" in open ? open : undefined;
  const discard = useCommentForm();
  const comment = useMemo(() => {
    if (!revision || draft?.saving) return undefined;
    const byLine = new Map<string, DiffComment[]>();
    for (const note of notes) {
      if (note.path !== path || note.revision !== revision) continue;
      const key = address(note);
      const group = byLine.get(key);
      if (group) group.push(note);
      else byLine.set(key, [note]);
    }
    return { open: (line: ChangedLine) => setOpen({ ...line, path, revision }), notes: byLine };
  }, [notes, path, revision, draft?.saving]);
  const [stale, setStale] = useState<Set<DiffComment>>(new Set());
  const [error, setError] = useState("");
  const checking = draft?.saving;
  const message = useChats((s) => (open ? s.threads[threadId]?.draft : undefined)) ?? "";
  const workspace = useChats((s) =>
    open && repository ? s.threads[threadId]?.workspace : undefined,
  );
  const description = workspace && checkoutDescription(workspace, root);
  const folder = description && description + ".";
  const sizeError =
    open === "review" && !checking ? diffSizeError(diffBudget(message, notes, folder)) : undefined;
  const mounted = useRef(false);
  const origin = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const [editIndex, setEditIndex] = useState<number>();
  const [removal, setRemoval] = useState<{ note: DiffComment; trigger: HTMLButtonElement }>();
  const removalIndex = removal ? notes.indexOf(removal.note) : -1;
  useLayoutEffect(() => {
    if (
      checking &&
      (document.activeElement === document.body || document.activeElement?.matches(":disabled"))
    )
      heading.current?.focus();
  }, [checking]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function identity() {
    return {
      id: crypto.randomUUID(),
      reviewRevision: host.chats.getState().threads[threadId]?.diffRevision ?? 0,
    };
  }

  function update(next: DiffComment[]) {
    write(
      next.length
        ? { notes: next, source: draft?.source ?? editSource(host, threadId, root) }
        : undefined,
      draft,
    );
    setError("");
    if (!next.length) setOpen(undefined);
  }

  async function append() {
    const original = host.chats.getState().threads[threadId];
    if (!original || !draft || draft.saving || current() !== draft) return;
    const submission = diffSubmission(notes);
    if (submission.error !== undefined) {
      setError(submission.error);
      return;
    }
    if (diffBudget(original.draft, notes, folder) < 0) return;
    const pending = { ...draft, saving: true };
    write(pending, draft);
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
          if (!mounted.current || current() !== pending) return;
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
      if (state.disconnected || !thread || state.selected !== threadId || thread.archived) {
        setError("Reopen Changes in this thread and try again.");
        return;
      }
      const checkout = checkoutDestination(host, threadId, thread.workspace, root, repository);
      if ("error" in checkout) {
        setError(checkout.error);
        return;
      }
      if (checkout.description !== description) {
        setError("Select the repository again in Changes.");
        return;
      }
      saving = true;
      await host.platform.remote.request({
        type: "thread",
        threadId,
        handoffPosition: original.handoffPosition,
        action: {
          type: "appendDiffComments",
          ...(repository && { trackedId: repository.id }),
          draft: original.draft,
          feedback: { repository: folder, comments: submission.comments },
        },
      });
      write(undefined, pending);
      if (mounted.current) {
        setOpen(undefined);
        added();
      }
    } catch (cause) {
      if (hasWorkspaceCode(cause, "diffReviewExpired")) {
        setError("This review expired. Check your draft and add any missing comments again.");
        return;
      }
      if (hasWorkspaceCode(cause, "commentDraftLimit")) {
        setError("Shorten the draft or remove a comment to fit the message.");
        return;
      }
      if (saving) {
        write({ ...draft, notes: notes.map((note) => ({ ...note, uncertain: true })) }, pending);
      }
      setError(
        saving
          ? "Could not confirm the update. Check your draft before trying again. Your comments are still here."
          : "Could not check these files. Your comments are still here. Try again.",
      );
    } finally {
      // Only a failed or interrupted append still owns the pending batch.
      write(draft, pending);
    }
  }

  const review = open === "review";
  return {
    panel,
    comment,
    openLine: (file: { path: string; revision: string }, line: ChangedLine) => {
      if (!checking && (file.revision === "working" || file.revision === "staged"))
        setOpen({ ...line, path: file.path, revision: file.revision });
    },
    count: (file: { path: string; revision: string }, line: ChangedLine) =>
      notes.filter(
        (note) =>
          note.path === file.path && note.revision === file.revision && sameChange(note, line),
      ).length,
    controls: (
      <>
        {!!notes.length && (
          <button
            ref={reviewButton}
            className="ws-review-count"
            disabled={checking}
            onClick={() => {
              setEditIndex(undefined);
              setOpen("review");
            }}
          >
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
                className="dialog ws-confirm ws-review ws-diff-review"
                onEscapeKeyDown={(event) => {
                  if (removal) {
                    event.preventDefault();
                    setRemoval(undefined);
                  }
                }}
                onOpenAutoFocus={(event) => {
                  origin.current =
                    document.activeElement instanceof HTMLElement ? document.activeElement : null;
                  if (review) {
                    event.preventDefault();
                    heading.current?.focus();
                  }
                }}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  // Saving rebuilds the diff widgets. The last removal also drops Review.
                  if (origin.current?.isConnected) origin.current.focus();
                  else (reviewButton.current ?? panel.current)?.focus();
                }}
                onKeyDown={(event) => event.stopPropagation()}
                onInteractOutside={(event) => event.preventDefault()}
              >
                <Dialog.Title ref={heading} tabIndex={-1}>
                  {review ? "Review comments" : editing ? "Edit comment" : "Add a comment"}
                </Dialog.Title>
                <Dialog.Description>
                  {review
                    ? "Check the latest diff and append these comments to your message. You decide when to send it."
                    : `${open.path} · ${open.revision} · ${lineLabel(open)}`}
                </Dialog.Description>
                {review ? (
                  <>
                    {notes.map((note, index) => (
                      <div className="ws-review-note" key={index}>
                        <button
                          className="ws-action"
                          disabled={checking}
                          aria-label={"Remove " + commentTarget(note, index)}
                          aria-description={shorten(note.comment, 160)}
                          aria-haspopup="dialog"
                          onClick={(event) => setRemoval({ note, trigger: event.currentTarget })}
                        >
                          <Trash2 size={15} />
                        </button>
                        <button
                          className="ws-action"
                          disabled={checking}
                          aria-label={"Edit " + commentTarget(note, index)}
                          aria-description={shorten(note.comment, 160)}
                          autoFocus={editIndex === index}
                          onClick={() => {
                            setEditIndex(index);
                            setOpen(note);
                          }}
                        >
                          <Pencil size={15} />
                        </button>
                        <small>
                          {note.path} · {note.revision} · {lineLabel(note)}
                        </small>
                        <code ref={focusScrollableQuote}>{note.text}</code>
                        <div dir="auto">{note.comment}</div>
                        {stale.has(note) && (
                          <p role="alert">
                            This change is out of date. Remove the comment and review the latest
                            diff.
                          </p>
                        )}
                      </div>
                    ))}
                    {removal && removalIndex >= 0 && (
                      <Dialog.Root open onOpenChange={() => setRemoval(undefined)}>
                        <Dialog.Portal>
                          <Dialog.Overlay className="shade discard-shade" />
                          <Dialog.Content
                            className="dialog ws-confirm ws-review discard-changes"
                            onOpenAutoFocus={(event) => {
                              event.preventDefault();
                              keep.current?.focus();
                            }}
                            onCloseAutoFocus={(event) => {
                              event.preventDefault();
                              if (current()?.notes.includes(removal.note)) removal.trigger.focus();
                              else heading.current?.focus();
                            }}
                          >
                            <Dialog.Title>
                              Remove {commentTarget(removal.note, removalIndex)}?
                            </Dialog.Title>
                            <Dialog.Description hidden>
                              {shorten(removal.note.comment, 160)}
                            </Dialog.Description>
                            <code dir="auto" tabIndex={0}>
                              {removal.note.comment}
                            </code>
                            <div className="row">
                              <Dialog.Close className="soft-btn" ref={keep}>
                                Keep comment
                              </Dialog.Close>
                              <Dialog.Close
                                className="primary-btn"
                                disabled={checking}
                                onClick={() =>
                                  update(notes.filter((note) => note !== removal.note))
                                }
                              >
                                Remove comment
                              </Dialog.Close>
                            </div>
                          </Dialog.Content>
                        </Dialog.Portal>
                      </Dialog.Root>
                    )}
                    {error && <p role="alert">{error}</p>}
                    {sizeError && <p role="alert">{sizeError}</p>}
                    <div className="row">
                      <Dialog.Close className="soft-btn" disabled={checking}>
                        Back
                      </Dialog.Close>
                      <button
                        className="primary-btn"
                        disabled={checking || !!sizeError}
                        onClick={() => void append()}
                      >
                        {checking ? "Checking…" : "Add to draft"}
                      </button>
                    </div>
                  </>
                ) : (
                  <CommentForm
                    form={discard.form}
                    threadId={threadId}
                    detail={root + " · " + open.path + " · " + lineLabel(open)}
                    initial={editing?.comment}
                    quote={open.text}
                    validate={validateDiffComment(message, notes, open, folder)}
                    save={(comment) => {
                      if (editing) {
                        const next =
                          editing.comment === comment
                            ? editing
                            : { ...editing, ...identity(), uncertain: false, comment };
                        if (stale.has(editing))
                          setStale(new Set([...stale].map((n) => (n === editing ? next : n))));
                        update(notes.map((n) => (n === editing ? next : n)));
                        setOpen("review");
                        return;
                      }
                      update([...notes, { ...open, ...identity(), comment }]);
                      setOpen(undefined);
                    }}
                  />
                )}
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </Dialog.Root>
      </>
    ),
  };
}

import { editorDrafts, useDiscard } from "../host/editorDrafts";
import { useMemo, useState } from "react";
import { DiffViewer } from "./DiffViewer";
import { lineLabel, changedLines } from "./diffComments";
import { PatchExcerpt } from "./PatchExcerpt";
import type {
  GithubDetail,
  GithubReviewLine,
  GithubReviewLines,
  GithubReviewThread,
  GithubWrite,
  RepositoryTarget,
} from "@tuki/protocol";

type Target = Omit<Extract<GithubWrite, { type: "reply" }>, "type" | "body">;

export type LineDraft = { target: GithubReviewLine; body: string };

export function LineComment({
  root,
  target: repository,
  reload,
  item,
  changes,
  draft,
  setDraft,
  review,
  refreshRequired,
}: {
  root: string;
  target?: RepositoryTarget;
  reload?: (path: string, batch: object) => Promise<{ patch: string }>;
  item: GithubDetail["item"];
  changes?: GithubReviewLines;
  draft?: LineDraft;
  setDraft: (draft?: LineDraft) => void;
  review: (change: GithubWrite) => void;
  refreshRequired: boolean;
}) {
  const guard = useDiscard(!!draft?.body, true);
  const target = draft?.target;
  const files = useMemo(
    () =>
      changes?.files?.map(({ path, patch }) => ({
        path,
        revision: item.head,
        async load() {
          if (patch == null) throw Error();
          return { patch };
        },
        verify: reload ? (batch: object) => reload(path, batch) : undefined,
      })),
    [changes, item.head, reload],
  );
  const fresh = useMemo(() => {
    if (!target) return false;
    const patch = changes?.files?.find((f) => f.path === target.path)?.patch;
    return (
      !!patch &&
      changedLines(patch).some(
        (l) =>
          l.number === target.line &&
          l.text === (target.side === "RIGHT" ? "+" : "-") + target.text,
      )
    );
  }, [target, changes]);
  if (!changes && !target) return null;
  const lines = changes?.lines ?? [];
  const index = lines.findIndex(
    (line) =>
      line.path === target?.path &&
      line.line === target.line &&
      line.side === target.side &&
      line.text === target.text,
  );
  return (
    <section aria-label="New line discussion">
      {guard.dialog}
      {files ? (
        <DiffViewer
          title="Pull request diff"
          key={item.id + ":" + item.head}
          files={files}
          root={root}
          target={repository}
          scope={"Pull request #" + item.id}
          label={(file, line) => `Comment on ${file.path}, ${lineLabel(line)} ${line.text}`}
          comment={(file, line) =>
            setDraft({
              target: {
                path: file.path,
                line: line.number,
                side: line.text[0] === "+" ? "RIGHT" : "LEFT",
                text: line.text.slice(1),
              },
              body: draft?.body ?? "",
            })
          }
        />
      ) : (
        changes &&
        (lines.length ? (
          <pre
            className="ws-patch gh-diff"
            role="region"
            aria-label="Pull request diff"
            tabIndex={0}
          >
            {(changes.rows ?? lines.flatMap((line, i) => [line.path, i])).map((row, i) => {
              if (typeof row === "string")
                return (
                  <span key={i} data-sign={row[0]}>
                    {row}
                    {"\n"}
                  </span>
                );
              const line = lines[row]!;
              const added = line.side === "RIGHT";
              return (
                <button
                  key={i}
                  className="gh-line"
                  aria-pressed={row === index}
                  aria-label={`Comment on ${line.path}, ${added ? "added" : "removed"} line ${line.line} ${added ? "+" : "-"}${line.text}`}
                  onClick={() => setDraft({ target: line, body: draft?.body ?? "" })}
                >
                  <span>{line.line}</span>
                  <span data-sign={added ? "+" : "-"}>
                    {added ? "+" : "-"}
                    {line.text}
                  </span>
                </button>
              );
            })}
          </pre>
        ) : (
          <p>No changed lines available.</p>
        ))
      )}
      {changes?.partial && <p>Some lines are unavailable. Open GitHub for the full diff.</p>}
      {draft && (
        <>
          <code>
            {draft.target.path}:{draft.target.line}
          </code>
          <pre>
            {draft.target.side === "RIGHT" ? "+" : "-"}
            {draft.target.text}
          </pre>
          <label>
            Line comment
            <textarea
              dir="auto"
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </label>
          <div className="gh-tools">
            <button className="soft-btn" onClick={() => guard.confirm(() => setDraft())}>
              Cancel comment
            </button>
            <button
              className="primary-btn"
              disabled={refreshRequired || !draft.body.trim() || (!!changes && !fresh && index < 0)}
              onClick={() =>
                review({ type: "startDiscussion", id: item.id, head: item.head, ...draft })
              }
            >
              Review comment
            </button>
          </div>
        </>
      )}
    </section>
  );
}

// Reloading a pull after a successful post unmounts all of its discussions.
// Keep other replies in the panel, scoped to the comment the user read.
type Reply = { target: Target; text: string; base?: string };
const useReplies = editorDrafts<Map<string, Reply>>();
export function useReviewReplies(repo: string | undefined, scope = "", base?: string) {
  const [drafts = new Map<string, Reply>(), write, read] = useReplies(
    JSON.stringify([scope, repo]),
  );
  const [active, setActive] = useState<string>();
  const key = (target: Target) =>
    JSON.stringify([
      target.id,
      target.head,
      base,
      target.threadId,
      target.updatedAt,
      target.path,
      target.originalBody,
    ]);
  function discard(id: string) {
    const next = new Map(read());
    if (next.get(id) !== drafts.get(id)) return;
    if (active === id) setActive(undefined);
    next.delete(id);
    write(next.size ? next : undefined);
  }
  return {
    earlier({ item, reviewThreads }: GithubDetail) {
      return Array.from(drafts).flatMap(([id, { target, text, base: originalBase }]) => {
        if (target.id !== item.id) return [];
        const thread = reviewThreads?.find((t) => t.id === target.threadId);
        if (
          item.state === "open" &&
          thread &&
          target.head === item.head &&
          originalBase === base &&
          thread.updatedAt === target.updatedAt &&
          target.path === thread.path &&
          target.originalBody === thread.comments[0]?.body
        )
          return [];
        return [{ text, discard: () => discard(id) }];
      });
    },
    get(target: Target) {
      if (active === key(target) && !drafts.has(active)) return "";
      return drafts.get(key(target))?.text;
    },
    set(target: Target, text?: string) {
      if (text === undefined) return discard(key(target));
      const next = new Map(read());
      setActive(text === "" ? key(target) : undefined);
      if (!text) next.delete(key(target));
      else next.set(key(target), { target, text, base });
      write(next.size ? next : undefined);
    },
  };
}

type Props = {
  refreshRequired?: boolean;
  detail: GithubDetail;
  review: (change: GithubWrite) => void;
  replies: ReturnType<typeof useReviewReplies>;
};

export function ReviewThreads({ detail, review, replies, refreshRequired }: Props) {
  const { reviewThreads: threads, moreReviewThreads, item } = detail;
  if (!threads) return <p>Review threads unavailable. Refresh to try again.</p>;
  if (!threads.length) return <p>No inline review comments.</p>;
  return (
    <section aria-label="Review threads">
      <h4>Review threads ({threads.length})</h4>
      {moreReviewThreads && <p>Showing the first 100 comments. Check GitHub for later replies.</p>}
      {threads.map((thread) => (
        <Discussion
          key={item.head + ":" + thread.id}
          thread={thread}
          item={item}
          review={review}
          replies={replies}
          refreshRequired={refreshRequired}
        />
      ))}
    </section>
  );
}

function Discussion({
  refreshRequired,
  thread,
  item,
  review,
  replies,
}: {
  refreshRequired?: boolean;
  thread: GithubReviewThread;
  item: GithubDetail["item"];
  review: Props["review"];
  replies: Props["replies"];
}) {
  const target = {
    id: item.id,
    threadId: thread.id,
    path: thread.path,
    originalBody: thread.comments[0]!.body,
    updatedAt: thread.updatedAt,
    head: item.head,
  };
  const reply = replies.get(target);
  const guard = useDiscard(!!reply, true);
  const [open, setOpen] = useState(reply !== undefined);
  const line = thread.line ?? thread.originalLine;
  return (
    <details className="gh-discussion" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <code>
          {thread.path}
          {line != null && ":" + line}
        </code>
        {thread.outdated && <strong> · Outdated</strong>}
        {thread.resolution?.resolved && <strong> · Resolved</strong>}
        <span dir="auto">{thread.comments[0]?.body}</span>
      </summary>
      {open && thread.diffHunk && <PatchExcerpt text={thread.diffHunk} label="Reviewed lines" />}
      {thread.comments.map((comment) => (
        <div className="gh-comment" key={comment.id}>
          <strong>
            <bdi>{comment.author || "Former user"}</bdi>
          </strong>{" "}
          <time dateTime={comment.createdAt}>{comment.createdAt.slice(0, 10)}</time>
          <div dir="auto">{comment.body}</div>
        </div>
      ))}
      {item.state === "open" &&
        thread.resolution?.canResolve &&
        !thread.resolution.resolved &&
        !thread.outdated &&
        thread.line != null && (
          <button
            className="soft-btn"
            disabled={refreshRequired}
            onClick={() =>
              review({
                type: "resolveDiscussion",
                ...target,
                line: thread.line!,
                commentCount: thread.comments.length,
                revision: thread.resolution!.revision,
              })
            }
          >
            Review resolution
          </button>
        )}
      {item.state === "open" &&
        (reply === undefined ? (
          <button className="soft-btn" onClick={() => replies.set(target, "")}>
            Reply
          </button>
        ) : (
          <>
            <label>
              Reply to discussion
              <textarea
                dir="auto"
                value={reply}
                onChange={(e) => replies.set(target, e.target.value)}
              />
            </label>
            <div className="gh-tools">
              {guard.dialog}
              <button className="soft-btn" onClick={() => guard.confirm(() => replies.set(target))}>
                Cancel reply
              </button>
              <button
                className="primary-btn"
                disabled={!reply.trim()}
                onClick={() =>
                  review({
                    type: "reply",
                    ...target,
                    body: reply,
                  })
                }
              >
                Review reply
              </button>
            </div>
          </>
        ))}
    </details>
  );
}

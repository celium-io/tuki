import { useState } from "react";
import { PatchExcerpt } from "./PatchExcerpt";
import type {
  GithubDetail,
  GithubReviewLine,
  GithubReviewLines,
  GithubReviewThread,
  GithubWrite,
} from "@tuki/protocol";

type Target = Omit<Extract<GithubWrite, { type: "reply" }>, "type" | "body">;

export type LineDraft = { target: GithubReviewLine; body: string };

export function LineComment({
  item,
  changes,
  draft,
  setDraft,
  review,
  refreshRequired,
}: {
  item: GithubDetail["item"];
  changes?: GithubReviewLines;
  draft?: LineDraft;
  setDraft: (draft?: LineDraft) => void;
  review: (change: GithubWrite) => void;
  refreshRequired: boolean;
}) {
  const target = draft?.target;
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
      {changes &&
        (lines.length ? (
          <label>
            Changed line
            <select
              value={index}
              onChange={(e) => {
                const line = lines[Number(e.target.value)];
                if (line) setDraft({ target: line, body: draft?.body ?? "" });
              }}
            >
              <option value={-1} disabled>
                Choose a line…
              </option>
              {lines.map((line, i) => (
                <option key={i} value={i}>
                  {line.path}:{line.line} {line.side === "RIGHT" ? "+" : "−"} {line.text}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p>No changed lines available.</p>
        ))}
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
            <button className="soft-btn" onClick={() => setDraft()}>
              Cancel comment
            </button>
            <button
              className="primary-btn"
              disabled={refreshRequired || !draft.body.trim() || (!!changes && index < 0)}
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
export function useReviewReplies(repo: string | undefined) {
  const [drafts, setDrafts] = useState(() => new Map<string, { target: Target; text: string }>());
  const key = (target: Target) =>
    JSON.stringify([repo, target.id, target.head, target.threadId, target.updatedAt]);
  return {
    get(target: Target) {
      const draft = drafts.get(key(target));
      if (draft?.target.path === target.path && draft.target.originalBody === target.originalBody)
        return draft.text;
    },
    set(target: Target, text?: string) {
      setDrafts((previous) => {
        const next = new Map(previous);
        if (text === undefined) next.delete(key(target));
        else next.set(key(target), { target, text });
        return next;
      });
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
              <button className="soft-btn" onClick={() => replies.set(target)}>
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

import { WebLink } from "../WebLink";
import { useDiscard } from "../host/editorDrafts";
import { useEffect, useRef, useState } from "react";
import type { ThreadImpact } from "@tuki/protocol";
import { useHost } from "../host/host";
import { useChats } from "../chat/state";
import * as Dialog from "@radix-ui/react-dialog";
import { basename, type Thread } from "../chat/history";
import { useChatActions } from "../chat/store";

export interface Selection {
  type: "rename" | "delete" | "archive" | "settle" | "snooze";
  thread: Thread;
}
export function ThreadDialog({ selection, close }: { selection: Selection; close: () => void }) {
  const { type, thread } = selection;
  if (type === "rename") return <RenameDialog thread={thread} close={close} />;
  if (type === "snooze") return <SnoozeDialog thread={thread} close={close} />;
  if (type === "settle") return <SettleDialog thread={thread} close={close} />;
  return <EditDialog selection={selection} close={close} />;
}
function RenameDialog({ thread, close }: { thread: Thread; close: () => void }) {
  const { renameThread } = useChatActions();
  const current = useChats((s) => s.threads[thread.id]);
  const [reviewed, setReviewed] = useState(thread);
  const [title, setTitle] = useState(thread.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const guard = useDiscard(title !== reviewed.title);
  const changed =
    !current ||
    current.workspace !== thread.workspace ||
    current.handoffPosition !== thread.handoffPosition ||
    current.archived !== thread.archived;
  const conflict = current && current.title !== reviewed.title;
  const blocked = saving || changed || conflict || !title.trim();

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) guard.confirm(close);
      }}
    >
      <Dialog.Portal>
        {guard.dialog}
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog rename-dialog">
          <Dialog.Title>Rename thread</Dialog.Title>
          <Dialog.Description>{basename(thread.workspace)}</Dialog.Description>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              if (blocked) return;
              setSaving(true);
              setError("");
              try {
                await renameThread(reviewed, title.trim());
                close();
              } catch (reason) {
                setError(
                  reason instanceof Error ? reason.message : "Couldn’t save the title. Try again.",
                );
              } finally {
                setSaving(false);
              }
            }}
          >
            <input
              ref={input}
              dir="auto"
              aria-label="Thread title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onFocus={(e) => e.target.select()}
              readOnly={saving}
              maxLength={120}
            />
            {!saving &&
              (changed ? (
                <p role="alert">This thread changed. Close and review it again.</p>
              ) : conflict ? (
                <>
                  <p role="alert">
                    The title changed to “<bdi>{current.title}</bdi>”. Keep editing to replace it,
                    or cancel to leave it unchanged.
                  </p>
                  <button
                    type="button"
                    className="soft-btn"
                    onClick={() => {
                      setReviewed(current);
                      setError("");
                      input.current?.focus();
                    }}
                  >
                    Keep editing
                  </button>
                </>
              ) : (
                error && <p role="alert">{error}</p>
              ))}
            <div className="row">
              <Dialog.Close className="soft-btn" disabled={saving}>
                Cancel
              </Dialog.Close>
              <button type="submit" className="primary-btn" disabled={blocked}>
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
function EditDialog({ selection, close }: { selection: Selection; close: () => void }) {
  const { deleteThread, setArchived } = useChatActions();
  const { type, thread } = selection;
  const deleting = type === "delete";
  const host = useHost();
  const revision = useChats((s) => s.taskGraphRevision);
  const current = useChats((s) => s.threads[thread.id]);
  const changed =
    !current ||
    current.title !== thread.title ||
    current.draft !== thread.draft ||
    current.workspace !== thread.workspace ||
    current.handoffPosition !== thread.handoffPosition ||
    current.archived !== thread.archived;
  const children = useChats((s) =>
    Object.values(s.threads)
      .filter((t) => t.parentId === thread.id)
      .map((t) => t.id)
      .join(","),
  );
  const [impact, setImpact] = useState<ThreadImpact>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    setImpact(undefined);
    setError(false);
    void host.platform.remote.request({ type: "threadImpact", threadId: thread.id }).then(
      (result) => {
        if (live) setImpact(result);
      },
      () => {
        if (live) setError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [host, thread.id, revision, children]);
  const blocked =
    !impact ||
    changed ||
    current.busy ||
    (deleting && (impact.unfinished > 0 || impact.remoteTasks > 0));
  const label = deleting ? "Delete" : "Archive";
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog">
          <Dialog.Title>{label + " this thread?"}</Dialog.Title>
          <Dialog.Description>
            {deleting ? (
              <>
                Permanently delete “{thread.title}”, its drafts, side chats, saved visuals and local
                usage records? Project files stay intact.
              </>
            ) : (
              <>Move “{thread.title}” and its side chats to Archived? You can restore them later.</>
            )}
          </Dialog.Description>
          {changed ? (
            <p role="alert">This thread changed. Close and review it again.</p>
          ) : error ? (
            <p role="alert">Couldn’t check this thread. Close and try again.</p>
          ) : !impact ? (
            <p role="status">Checking tasks and files…</p>
          ) : (
            <>
              {impact.tasks > 0 && (
                <p>
                  {impact.tasks} {impact.tasks === 1 ? "task" : "tasks"} · {impact.unfinished}{" "}
                  unfinished.{" "}
                  {deleting
                    ? impact.unfinished
                      ? "Complete or cancel unfinished tasks before deleting. Restore archived threads to edit tasks."
                      : "Their board entries will be removed."
                    : "Unfinished tasks stay on the board. Restore the thread to see finished tasks or make changes."}
                </p>
              )}
              {impact.remoteTasks > 0 && (
                <p>
                  Tuki is tracking {impact.remoteTasks} remote{" "}
                  {impact.remoteTasks === 1 ? "task" : "tasks"}.{" "}
                  {deleting
                    ? "Wait for remote work to finish before deleting this thread."
                    : "Archiving leaves remote work running."}
                </p>
              )}
              {impact.subthreads > 0 && (
                <p>
                  {deleting ? (
                    <>
                      {impact.subthreads}{" "}
                      {impact.subthreads === 1 ? "subthread stays" : "subthreads stay"} available
                      separately.
                    </>
                  ) : (
                    "Finished subthreads move with this thread. Running threads, drafts and requests for your attention stay where they are."
                  )}
                </p>
              )}
              {impact.boardReaders !== undefined && (deleting || impact.boardReaders > 0) && (
                <p>
                  {deleting ? "The shared whiteboard is deleted too. " : ""}
                  {impact.boardReaders > 0 &&
                    `${impact.boardReaders} linked ${
                      impact.boardReaders === 1 ? "thread loses" : "threads lose"
                    } access to ${deleting ? "it" : "the shared whiteboard until you restore this thread"}.`}
                </p>
              )}
              {impact.checkout && (
                <p>
                  The worktree checkout stays on disk.{" "}
                  {impact.checkout.dirty === null
                    ? "Couldn’t check for local changes."
                    : impact.checkout.dirty
                      ? "It contains uncommitted changes or local files."
                      : "It has no uncommitted changes."}
                </p>
              )}
            </>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (blocked) return;
              if (deleting) void deleteThread(thread);
              else void setArchived(thread, true);
              close();
            }}
          >
            <div className="row">
              <Dialog.Close className="soft-btn">Cancel</Dialog.Close>
              <button type="submit" className="primary-btn" disabled={blocked}>
                {label}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
function SettleDialog({ thread, close }: { thread: Thread; close: () => void }) {
  const { settleThread, selectThread } = useChatActions();
  const host = useHost();
  const current = useChats((s) => s.threads[thread.id]);
  const changed =
    !current ||
    current.archived ||
    current.busy ||
    current.waiting ||
    current.organizationRevision !== thread.organizationRevision ||
    current.workspace !== thread.workspace ||
    current.handoffPosition !== thread.handoffPosition ||
    current.draft !== thread.draft ||
    current.title !== thread.title;
  const [impact, setImpact] = useState<ThreadImpact>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const review = impact?.settlement;
  useEffect(() => {
    let live = true;
    void host.platform.remote
      .request({ type: "threadImpact", threadId: thread.id, settle: true })
      .then(
        (result) => {
          if (!live) return;
          if (!result?.settlement)
            setError("Settlement review unavailable. Update the host and try again.");
          else setImpact(result);
        },
        (reason: unknown) => {
          if (live)
            setError(reason instanceof Error ? reason.message : "Couldn’t check this thread.");
        },
      );
    return () => {
      live = false;
    };
  }, [host, thread.id, retry]);

  function confirm() {
    if (!review || saving || changed || error) return;
    setSaving(true);
    void settleThread(thread, review.revision).then(close, (reason: unknown) => {
      setSaving(false);
      setError(reason instanceof Error ? reason.message : "Couldn’t settle this thread.");
    });
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog settle-dialog">
          <Dialog.Title>
            {review?.needsReview ? "Review before settling" : "Settle this thread?"}
          </Dialog.Title>
          <Dialog.Description>
            Move “{thread.title}” to Settled? Files, tasks and pull requests stay as they are.
          </Dialog.Description>
          {changed && !saving ? (
            <p role="alert">This thread changed. Close and review it again.</p>
          ) : error ? (
            <>
              <p role="alert">{error}</p>
              <button
                className="soft-btn"
                onClick={() => {
                  setImpact(undefined);
                  setError("");
                  setRetry(retry + 1);
                }}
              >
                Check again
              </button>
            </>
          ) : !review || !impact ? (
            <p role="status">Checking tasks, pull requests and files…</p>
          ) : (
            <div className="settle-evidence">
              {review.tasks.map((task, index) => (
                <p key={index}>
                  Unfinished task ·{" "}
                  <button
                    className="soft-btn"
                    disabled={saving}
                    onClick={() => {
                      close();
                      void selectThread(task.threadId);
                    }}
                  >
                    {task.title}
                  </button>
                </p>
              ))}
              {impact.remoteTasks > 0 && <p>Remote tasks still running · {impact.remoteTasks}</p>}
              {review.pulls.map((pull) => (
                <p key={pull.repo + ":" + pull.id}>
                  {pull.open ? "Open pull request" : "Pull request status unknown"} ·{" "}
                  <WebLink
                    onSidebar={close}
                    href={`https://github.com/${pull.repo}/pull/${pull.id}`}
                  >
                    {pull.repo}#{pull.id}
                  </WebLink>{" "}
                  {pull.title}
                  {pull.base && <> → {pull.base}</>}
                </p>
              ))}
              {review.repositories.map((repo) => (
                <CheckoutEvidence key={repo.threadId} repo={repo} />
              ))}
              {review.unknown && (
                <p>
                  {review.unavailable ??
                    "Some checks were unavailable. Review the work on the host before settling."}
                </p>
              )}
              {impact.subthreads > 0 && (
                <p>Finished subthreads move too. Drafts and active work stay where they are.</p>
              )}
            </div>
          )}
          <div className="row">
            <Dialog.Close disabled={saving} className="soft-btn">
              {thread.organization ? "Cancel" : "Keep active"}
            </Dialog.Close>
            <button
              className="primary-btn"
              disabled={!!error || changed || saving || !review}
              onClick={confirm}
            >
              {saving ? "Checking…" : review?.needsReview ? "Settle anyway" : "Settle"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
function CheckoutEvidence({ repo }: { repo: import("@tuki/protocol").SettlementRepository }) {
  const thread = useChats((s) => s.threads[repo.threadId]);
  return (
    <p>
      <strong>{thread ? basename(thread.workspace) : "Checkout"}</strong>
      <br />
      {repo.dirty === null
        ? "Local changes unknown"
        : repo.dirty
          ? "Uncommitted changes"
          : "No uncommitted changes"}
      <br />
      {repo.ahead === null ? (
        "Commit comparison unavailable"
      ) : (
        <>
          {repo.ahead} {repo.ahead === 1 ? "commit" : "commits"} outside {repo.target}
        </>
      )}
    </p>
  );
}

function SnoozeDialog({ thread, close }: { thread: Thread; close: () => void }) {
  const { setOrganization } = useChatActions();
  const [date, setDate] = useState("");
  const [expired, setExpired] = useState(false);
  const until = Date.parse(date);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog">
          <Dialog.Title>Snooze thread</Dialog.Title>
          <Dialog.Description>
            Choose when “{thread.title}” returns to Projects in your local time.
          </Dialog.Description>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!(until > Date.now())) return setExpired(true);
              void setOrganization(thread, { type: "snoozed", until });
              close();
            }}
          >
            <label>
              Wake date and time
              <input
                type="datetime-local"
                required
                value={date}
                onChange={(e) => {
                  setExpired(false);
                  setDate(e.target.value);
                }}
              />
            </label>
            {(expired || (date && !(until > Date.now()))) && (
              <p role="alert">Choose a future date and time.</p>
            )}
            <div className="row">
              <Dialog.Close type="button" className="soft-btn">
                Cancel
              </Dialog.Close>
              <button className="primary-btn">Snooze</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

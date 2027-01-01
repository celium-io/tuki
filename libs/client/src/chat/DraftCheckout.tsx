import { useState } from "react";
import { GitBranch } from "lucide-react";
import type { DraftCheckout } from "@tuki/protocol";
import { useHost, type Host } from "../host/host";
import type { Thread } from "../model/model";

type Review = Extract<DraftCheckout, { state: "review" }>;

// A setup reply and the updated selection may arrive in either order.
// Never send to a different checkout or consume a draft edited during setup.
function prepared(host: Host, original: Thread, branch: string) {
  return new Promise<Thread>((resolve, reject) => {
    function finish(error?: string, thread?: Thread) {
      clearTimeout(timer);
      stop();
      if (thread) resolve(thread);
      else reject(new Error(error));
    }
    function check() {
      const state = host.chats.getState();
      const thread = state.threads[original.id];
      const chat = state.chats[original.id];
      if (
        state.disconnected ||
        state.selected !== original.id ||
        !thread ||
        thread.draft !== original.draft ||
        thread.draftGeneration !== original.draftGeneration ||
        thread.provider !== original.provider
      )
        return finish("The draft changed. Review it before sending.");
      if (thread.workspace === original.workspace || !chat) return;
      if (thread.worktreeBranch && thread.worktreeBranch !== branch)
        return finish("The branch changed. Review the checkout.");
      if (chat.defaultError || chat.modelError || thread.agentFailure)
        return finish("Review the agent settings before sending.");
      if (
        chat.status === "starting" ||
        chat.pendingModel ||
        chat.pendingMode ||
        thread.checkingDefaults
      )
        return;
      finish(undefined, thread);
    }
    const timer = setTimeout(
      () => finish("The worktree was created. Check the agent before sending."),
      30000,
    );
    const stop = host.chats.subscribe(check);
    check();
  });
}

export function useDraftCheckout(thread: Thread, enabled: boolean) {
  const host = useHost();
  const [choice, choose] = useState<{ id: string; branch: string }>();
  const [review, showReview] = useState<Review & { thread: string; draft: string }>();
  const [progress, setProgress] = useState<string>();
  const [error, setError] = useState<{ id: string; message: string }>();
  const own = choice?.id === thread.id ? choice : undefined;
  const selected = enabled && (thread.newWorktree || !!own);
  const owner = host.platform.capabilities.manageHost;
  const current =
    review?.thread === thread.id && review.draft === thread.draft ? review : undefined;
  async function prepare() {
    setError(undefined);
    setProgress(thread.id);
    try {
      const result = await host.platform.remote.request({
        type: "prepareDraftWorktree",
        root: thread.workspace,
        threadId: thread.id,
        draftRevision: thread.draftRevision ?? 0,
        branch: current?.branch || own?.branch.trim() || undefined,
        review: current?.revision,
      });
      if (result.state === "review") {
        showReview({ ...result, thread: thread.id, draft: thread.draft });
        return;
      }
      choose(undefined);
      showReview(undefined);
      return await prepared(host, thread, result.branch);
    } catch (e) {
      showReview(undefined);
      setError({
        id: thread.id,
        message: e instanceof Error ? e.message : "Could not prepare the worktree.",
      });
    } finally {
      setProgress(undefined);
    }
  }
  const toggle = () => {
    showReview(undefined);
    setError(undefined);
    choose(selected ? undefined : { id: thread.id, branch: "" });
    if (thread.newWorktree)
      void host.platform.remote
        .request({
          type: "thread",
          threadId: thread.id,
          handoffPosition: thread.handoffPosition,
          action: { type: "useCurrentCheckout", root: thread.workspace },
        })
        .catch(host.report);
  };
  const controls = (confirm: () => void, disabled: boolean) => (
    <>
      {enabled && (owner || selected) && (
        <div className="draft-checkout">
          {owner ? (
            <button
              type="button"
              className="text-action"
              aria-pressed={selected}
              onClick={toggle}
              disabled={!!progress}
            >
              <GitBranch size={14} aria-hidden />
              New worktree
            </button>
          ) : (
            <span>New worktree</span>
          )}
          {selected && owner && (
            <input
              aria-label="New worktree branch"
              value={current?.branch ?? own?.branch ?? ""}
              placeholder="Name from first message"
              disabled={!!progress}
              onChange={(e) => {
                showReview(undefined);
                choose({ id: thread.id, branch: e.target.value });
              }}
            />
          )}
          {progress === thread.id && <small role="status">Preparing worktree…</small>}
          {current && (
            <div role="group" aria-label="Review local files">
              <strong>Copy these ignored files?</strong>
              <ul>
                {current.files.map((path) => (
                  <li key={path}>
                    <bdi>{path}</bdi>
                  </li>
                ))}
              </ul>
              <p>
                Setup commands and the agent can read these files. Tuki will remember this list
                until the patterns or matches change.
              </p>
              <small>Starting at {current.commit.slice(0, 10)}</small>
              <button type="button" className="primary-btn" disabled={disabled} onClick={confirm}>
                Copy and send
              </button>
            </div>
          )}
        </div>
      )}
      {error?.id === thread.id && (
        <div role="alert" className="model-notice model-error">
          {error.message}
        </div>
      )}
    </>
  );
  return { selected, prepare, controls, review: !!current };
}

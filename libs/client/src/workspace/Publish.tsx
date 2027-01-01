import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import type { PublishPlan } from "@tuki/protocol";
import { useHost } from "../host/host";
import { editSource, usePublishDraft } from "../host/UnsavedEdits";
import type { WorkspacePage } from "../platform/workspace";
import { GitSuggest, type GitTarget } from "./GitSuggest";

export function Publish({
  target,
  draftKey,
  page,
  message,
  busy,
  complete,
}: {
  target: GitTarget;
  draftKey: string;
  page: Extract<WorkspacePage, { type: "changes" }>;
  message: string;
  busy: boolean;
  complete: (number: number, submitted: string) => void;
}) {
  const host = useHost();
  const [saved, write, read] = usePublishDraft(draftKey);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const { snapshot } = page;
  if (!saved && (!snapshot || page.blocked)) return null;
  const plan = saved?.plan;
  const step = plan?.start.step;
  const stale = step === "commit" && snapshot !== plan?.review.snapshot;
  async function review() {
    setOpen(true);
    if (!snapshot || (saved && !stale)) return;
    setLoading(true);
    setError("");
    try {
      const next = await host.platform.remote.request({
        type: "reviewPublish",
        ...target,
        snapshot,
      });
      if (saved && (plan?.review.repo !== next.repo || plan.review.branch !== next.branch)) {
        setError(
          "The destination changed. Copy your text and discard this review before starting another.",
        );
        return;
      }
      write(
        {
          source: saved?.source ?? editSource(host, target.threadId, next.repo),
          paths: page.changes.filter((row) => row.revision === "staged").map((row) => row.path),
          plan: {
            message,
            title: "",
            body: "",
            draft: false,
            base: next.base,
            ...plan,
            review: next,
            start: { step: "commit" },
          },
        },
        saved,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  function change(fields: Partial<PublishPlan>) {
    if (saved) write({ ...saved, plan: { ...saved.plan, ...fields } }, saved);
  }
  async function publish() {
    if (!saved || !plan || read() !== saved || saved.busy) return;
    const pending = { ...saved, busy: true, error: undefined };
    write(pending, saved);
    try {
      const result = await host.platform.remote.request({
        type: "publish",
        ...target,
        plan,
        job: crypto.randomUUID(),
      });
      if (result.state === "stopped") {
        write({ ...saved, plan: { ...plan, start: result.next }, error: result.error }, pending);
        return;
      }
      write(undefined, pending);
      complete(result.number, plan.message);
      setOpen(false);
    } catch (e) {
      write({ ...saved, error: (e as Error).message }, pending);
    }
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) void review();
        else setOpen(false);
      }}
    >
      <Dialog.Trigger className="soft-btn" disabled={busy || loading}>
        {saved ? "Resume pull request" : "Commit, push and open pull request"}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog ws-confirm git-publish"
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Dialog.Title>Review pull request</Dialog.Title>
          <Dialog.Description>
            Git runs your hooks. Confirm to publish to GitHub through origin.
          </Dialog.Description>
          {loading && <p role="status">Reading the checkout…</p>}
          {error && <p role="alert">{error}</p>}
          {plan && saved && (
            <>
              <p>
                <bdi>{plan.review.repo}</bdi> · <bdi>{plan.review.branch}</bdi> →{" "}
                <bdi>{plan.base}</bdi>
              </p>
              {plan.start.step === "commit" ? (
                <>
                  <details open>
                    <summary>Staged files ({saved.paths.length})</summary>
                    <pre>{saved.paths.join("\n")}</pre>
                  </details>
                  <details open>
                    <summary>Other commits to push (local estimate)</summary>
                    <pre>{plan.review.unpublished || "None"}</pre>
                  </details>
                </>
              ) : (
                <p>
                  Committed {plan.start.head.slice(0, 10)}
                  {step === "pull" && " and pushed"}
                </p>
              )}
              <fieldset disabled={saved.busy || busy}>
                <label>
                  Commit message
                  <textarea
                    disabled={step !== "commit"}
                    value={plan.message}
                    onChange={(e) => change({ message: e.target.value })}
                  />
                </label>
                <label>
                  Base branch
                  <input value={plan.base} onChange={(e) => change({ base: e.target.value })} />
                </label>
                <label>
                  Title
                  <input value={plan.title} onChange={(e) => change({ title: e.target.value })} />
                </label>
                <label>
                  Description
                  <textarea
                    rows={3}
                    value={plan.body}
                    onChange={(e) => change({ body: e.target.value })}
                  />
                </label>
                {step === "commit" && !stale && (
                  <GitSuggest
                    target={target}
                    kind="pull"
                    apply={(value) => {
                      if (value.kind === "pull") change({ title: value.title, body: value.body });
                    }}
                  />
                )}
                <label className="git-publish-draft">
                  <input
                    type="checkbox"
                    checked={plan.draft}
                    onChange={(e) => change({ draft: e.target.checked })}
                  />{" "}
                  Draft pull request
                </label>
              </fieldset>
              {saved.error && <pre role="alert">{saved.error}</pre>}
              {stale && (
                <p role="alert">The staged files changed. Close and reopen to review them.</p>
              )}
              {saved.busy && <p role="status">Publishing…</p>}
              <div className="row">
                <Dialog.Close className="soft-btn">Close</Dialog.Close>
                <button
                  className="soft-btn"
                  disabled={saved.busy}
                  onClick={() => {
                    write(undefined, saved);
                    setOpen(false);
                  }}
                >
                  Discard review
                </button>
                <button
                  className="primary-btn"
                  disabled={
                    busy ||
                    loading ||
                    !!error ||
                    saved.busy ||
                    stale ||
                    !plan.message.trim() ||
                    !plan.title.trim() ||
                    !plan.base.trim() ||
                    plan.base === plan.review.branch
                  }
                  onClick={() => void publish()}
                >
                  {step === "commit"
                    ? "Commit, push and open pull request"
                    : step === "push"
                      ? "Push and open pull request"
                      : "Open pull request"}
                </button>
              </div>
            </>
          )}
          {!plan && <Dialog.Close className="soft-btn">Close</Dialog.Close>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

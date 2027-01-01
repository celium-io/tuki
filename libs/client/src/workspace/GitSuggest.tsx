import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import type { GitSuggestion, GitSuggestionReview } from "@tuki/protocol";
import { useHost } from "../host/host";
import { useProviderName } from "../agents/agents";
import { usePreferences } from "../preferences/store";

export type GitTarget = { threadId: string; trackedId?: string };

export function GitSuggest({
  target,
  kind,
  apply,
  disabled,
}: {
  target: GitTarget;
  kind: GitSuggestion["kind"];
  apply: (value: GitSuggestion) => void;
  disabled?: boolean;
}) {
  const host = useHost();
  const providerName = useProviderName();
  const off = usePreferences((state) => state.gitSuggestions.mode === "off");
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<GitSuggestionReview>();
  const [suggestion, setSuggestion] = useState<GitSuggestion>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (off) return null;
  async function load() {
    setBusy(true);
    setError("");
    setReview(undefined);
    setSuggestion(undefined);
    try {
      setReview(await host.platform.remote.request({ type: "reviewSuggestion", ...target }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function send(revision: string) {
    setBusy(true);
    try {
      setSuggestion(
        await host.platform.remote.request({ type: "suggestGit", ...target, kind, revision }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void load();
      }}
    >
      <Dialog.Trigger className="soft-btn" disabled={disabled || busy}>
        Suggest
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog ws-confirm git-suggest"
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Dialog.Title>
            {kind === "commit" ? "Suggest a commit message" : "Suggest pull request text"}
          </Dialog.Title>
          <Dialog.Description>
            {suggestion
              ? "Using this suggestion replaces the current text."
              : "Check for private data before sending. The model receives this context in a separate session with tools off."}
          </Dialog.Description>
          {busy && (
            <p role="status">{review ? "Writing suggestion…" : "Reading staged changes…"}</p>
          )}
          {error && <p role="alert">{error}</p>}
          {review && !suggestion && (
            <>
              <strong>
                {providerName(review.provider)} · {review.model}
              </strong>
              <pre tabIndex={0}>{review.context}</pre>
            </>
          )}
          {suggestion && (
            <pre tabIndex={0}>
              {suggestion.kind === "commit"
                ? suggestion.message
                : [suggestion.title, suggestion.body].join("\n\n")}
            </pre>
          )}
          <div className="row">
            <Dialog.Close className="soft-btn">{busy && review ? "Close" : "Cancel"}</Dialog.Close>
            {suggestion ? (
              <button
                className="primary-btn"
                disabled={disabled}
                onClick={() => {
                  apply(suggestion);
                  setOpen(false);
                }}
              >
                Use suggestion
              </button>
            ) : (
              review &&
              !error && (
                <button
                  className="primary-btn"
                  disabled={busy || disabled}
                  onClick={() => void send(review.revision)}
                >
                  Send to model
                </button>
              )
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

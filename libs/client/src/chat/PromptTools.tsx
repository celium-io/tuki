import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Trash2, X } from "lucide-react";
import type { StashedPrompt, ThreadAction } from "@tuki/protocol";
import type { Thread } from "./history";
import { useChatActions, useChats } from "./store";
import { promptLink, readPrompt } from "./promptLink";
import "./prompt-tools.css";
import { useHost } from "../host/host";

export type PromptPanel = "Stash" | "Prompt link";
type StashAction = Extract<
  ThreadAction,
  { type: "stashPrompt" | "restoreStashedPrompt" | "deleteStashedPrompt" }
>;
const interrupted = {
  stashPrompt: "Connection interrupted. Check Stash and the draft before saving again.",
  restoreStashedPrompt: "Connection interrupted. Check the draft before adding this prompt again.",
  deleteStashedPrompt: "Connection interrupted. Check Stash before deleting again.",
};

interface Props {
  panel?: PromptPanel;
  thread: Thread;
  inputId: string;
  stash: StashedPrompt[];
  hash?: string;
  close: () => void;
}

export function PromptTools({
  thread: { id, draft, handoffPosition },
  inputId,
  stash,
  panel,
  hash,
  close,
}: Props) {
  const host = useHost();
  const { setDraft } = useChatActions();
  const offline = useChats((state) => state.disconnected);
  const [pending, setPending] = useState(false);
  const busy = pending || offline;
  const attempt = useRef<StashAction | undefined>(undefined);
  const [failure, setFailure] = useState("");
  const alert = useRef<HTMLDivElement>(null);
  const stashId = useId();
  const [review, setReview] = useState<{ id: string; mode: "preview" | "delete" }>();
  const reviewed = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("");
  const [link, setLink] = useState("");
  const input = () => document.getElementById(inputId) as HTMLTextAreaElement | null;

  useLayoutEffect(() => {
    setFailure("");
    reviewed.current?.scrollIntoView({ block: "nearest" });
    return () => {
      attempt.current = undefined;
    };
  }, [review, handoffPosition]);

  useLayoutEffect(() => {
    alert.current?.scrollIntoView({ block: "nearest" });
  }, [failure]);

  function append(text: string) {
    setDraft(id, draft ? draft + "\n\n" + text : text);
    close();
    input()?.focus();
  }
  async function edit(action: StashAction) {
    attempt.current = action;
    setPending(true);
    setFailure("");
    try {
      await host.platform.remote.request({ type: "thread", threadId: id, handoffPosition, action });
      if (attempt.current !== action) return;
      setReview(undefined);
      input()?.focus();
    } catch (error) {
      if (attempt.current !== action) return;
      setFailure(
        host.chats.getState().disconnected
          ? interrupted[action.type]
          : error instanceof Error
            ? error.message
            : String(error),
      );
    } finally {
      attempt.current = undefined;
      setPending(false);
    }
  }
  async function copyLink() {
    setMessage("");
    setLink("");
    try {
      const url = promptLink(await host.platform.promptOrigin(), draft);
      try {
        await navigator.clipboard.writeText(url);
        setMessage("Link copied. Open it in Tuki on the web or paste into a message.");
      } catch {
        setMessage("Copy the link below.");
        setLink(url);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not create a prompt link.");
    }
  }
  if (hash) {
    const text = readPrompt(hash);
    return (
      <div className="prompt-panel" role="region" aria-label="Review prompt">
        <strong>Prompt from a link</strong>
        {text ? (
          <pre dir="auto">{text}</pre>
        ) : (
          <p role="alert">This prompt link is invalid, empty or too long.</p>
        )}
        <div className="row">
          {text && (
            <button className="soft-btn" onClick={() => append(text)}>
              Add to draft
            </button>
          )}
          <button className="text-action" onClick={close}>
            Discard
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="prompt-panel" role="region" aria-label={panel}>
      <div className="row">
        <strong>{panel}</strong>
        <div className="spacer" />
        <button className="icon" aria-label="Close prompt panel" onClick={close}>
          <X />
        </button>
      </div>
      {panel === "Stash" && (
        <>
          <div className="row">
            <button
              className="soft-btn"
              disabled={busy || !draft.trim()}
              onClick={() => void edit({ type: "stashPrompt", draft })}
            >
              Stash text
            </button>
            <small>Saved in this thread. Attachments stay in the draft.</small>
          </div>
          {failure && (
            <div className="stash-error" ref={alert} role="alert">
              {failure}
            </div>
          )}
          {stash.map((item, index) => {
            const mode = review?.id === item.id ? review.mode : undefined;
            const textId = `${stashId}-${item.id}`;
            return (
              <div className="row stash-row" key={item.id} ref={mode ? reviewed : undefined}>
                {mode === "delete" ? (
                  <>
                    <pre id={textId} dir="auto">
                      {item.text}
                    </pre>
                    <div className="stash-actions">
                      <button
                        className="text-action"
                        aria-describedby={textId}
                        disabled={busy}
                        onClick={() => void edit({ type: "deleteStashedPrompt", id: item.id })}
                      >
                        Delete
                      </button>
                      <button
                        className="text-action"
                        aria-describedby={textId}
                        onClick={() => setReview(undefined)}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <button
                      className="stash-toggle"
                      aria-expanded={mode === "preview"}
                      onClick={() => setReview(mode ? undefined : { id: item.id, mode: "preview" })}
                    >
                      {mode ? (
                        "Hide prompt"
                      ) : (
                        <span id={textId} className="stash-title" dir="auto">
                          {item.text}
                        </span>
                      )}
                      <ChevronDown aria-hidden="true" />
                    </button>
                    <div className="stash-actions">
                      <button
                        className="text-action"
                        aria-label={`Add to draft, prompt ${index + 1}`}
                        aria-describedby={textId}
                        disabled={busy}
                        onClick={() =>
                          void edit({ type: "restoreStashedPrompt", id: item.id, draft })
                        }
                      >
                        Add to draft
                      </button>
                      <button
                        className="icon"
                        disabled={busy}
                        aria-label={`Delete stashed prompt ${index + 1}`}
                        aria-describedby={textId}
                        onClick={() => setReview({ id: item.id, mode: "delete" })}
                      >
                        <Trash2 />
                      </button>
                    </div>
                    {mode && (
                      <pre id={textId} dir="auto">
                        {item.text}
                      </pre>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </>
      )}
      {panel === "Prompt link" && (
        <>
          <small>
            Anyone with the link can read the prompt text. Attachments and host access are excluded.
          </small>
          <button className="soft-btn" disabled={!draft.trim()} onClick={() => void copyLink()}>
            Copy prompt link
          </button>
          {link && (
            <input
              aria-label="Prompt URL"
              readOnly
              value={link}
              onFocus={(event) => event.currentTarget.select()}
            />
          )}
        </>
      )}
      {message && <small role="status">{message}</small>}
    </div>
  );
}

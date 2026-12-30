import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Trash2, X } from "lucide-react";
import type { StashedPrompt, ThreadAction } from "@tuki/protocol";
import type { Thread } from "./history";
import { useChatActions } from "./store";
import { promptLink, readPrompt } from "./promptLink";
import "./prompt-tools.css";
import { useHost } from "../host/host";

export type PromptPanel = "Stash" | "Prompt link";
interface Props {
  panel?: PromptPanel;
  thread: Thread;
  inputId: string;
  stash: StashedPrompt[];
  hash?: string;
  close: () => void;
}

export function PromptTools({
  thread: { id, draft, draftGeneration, handoffPosition },
  inputId,
  stash,
  panel,
  hash,
  close,
}: Props) {
  const host = useHost();
  const { setDraft } = useChatActions();
  const [busy, setBusy] = useState(false);
  const stashId = useId();
  const [review, setReview] = useState<{ id: string; mode: "preview" | "delete" }>();
  const reviewed = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<{ message: string; link?: string }>();
  const copyRequest = useRef(0);
  const input = () => document.getElementById(inputId) as HTMLTextAreaElement | null;

  useLayoutEffect(() => {
    if (panel !== "Prompt link") return;
    setResult(undefined);
    return () => {
      copyRequest.current++;
    };
  }, [panel, draft, draftGeneration]);

  useLayoutEffect(() => {
    reviewed.current?.scrollIntoView({ block: "nearest" });
  }, [review]);

  function append(text: string) {
    setDraft(id, draft ? draft + "\n\n" + text : text);
    close();
    input()?.focus();
  }
  async function edit(action: ThreadAction) {
    setBusy(true);
    try {
      await host.platform.remote.request({ type: "thread", threadId: id, handoffPosition, action });
      setReview(undefined);
      input()?.focus();
    } catch (error) {
      host.report(error);
    } finally {
      setBusy(false);
    }
  }
  async function copyLink() {
    const request = ++copyRequest.current;
    setResult(undefined);
    function show(message: string, link?: string) {
      if (request === copyRequest.current) setResult({ message, link });
    }
    try {
      const origin = await host.platform.promptOrigin();
      if (request !== copyRequest.current) return;
      const url = promptLink(origin, draft);
      try {
        await navigator.clipboard.writeText(url);
        show("Link copied. Open it in Tuki on the web or paste into a message.");
      } catch {
        show("Copy the link below.", url);
      }
    } catch (error) {
      show(error instanceof Error ? error.message : "Could not create a prompt link.");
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
          {result?.link && (
            <input
              aria-label="Prompt URL"
              readOnly
              value={result.link}
              onFocus={(event) => event.currentTarget.select()}
            />
          )}
        </>
      )}
      {result && <small role="status">{result.message}</small>}
    </div>
  );
}

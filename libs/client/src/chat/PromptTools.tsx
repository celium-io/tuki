import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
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
  thread: { id, draft, draftGeneration, handoffPosition },
  inputId,
  stash,
  panel,
  hash,
  close,
}: Props) {
  const host = useHost();
  const { setDraft } = useChatActions();
  const offline = useChats((state) => state.disconnected);
  const [saving, setSaving] = useState(false);
  const busy = saving || offline;
  const attempt = useRef<StashAction | undefined>(undefined);
  const [failure, setFailure] = useState("");
  const alert = useRef<HTMLDivElement>(null);
  const empty = !draft.trim();
  // Native disabled drops focus, including when a patch clears the draft before the reply.
  const pending = busy ? { "aria-disabled": true, "data-disabled": true } : undefined;
  const stashId = useId();
  const [selection, setReview] = useState<{ id: string; mode: "preview" | "delete" }>();
  const review =
    selection && stash.some((item) => item.id === selection.id) ? selection : undefined;
  const panelRef = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const neighbors = useRef<Element[] | null>(null);
  const [result, setResult] = useState<{ message: string; link?: string }>();
  const copyRequest = useRef(0);
  const input = () => document.getElementById(inputId) as HTMLTextAreaElement | null;

  // Capture focus before React removes a row, including changes from another viewer.
  const trackRow = useCallback((row: HTMLDivElement | null) => {
    if (!row) return;
    return () => {
      if (!row.contains(document.activeElement) || !row.parentElement) return;
      const rows = Array.from(row.parentElement.querySelectorAll(".stash-row"));
      const index = rows.indexOf(row);
      neighbors.current = [...rows.slice(index + 1), ...rows.slice(0, index).reverse()];
    };
  }, []);

  useLayoutEffect(() => {
    setFailure("");
    return () => {
      attempt.current = undefined;
    };
  }, [review, handoffPosition]);

  useLayoutEffect(() => {
    alert.current?.scrollIntoView({ block: "nearest" });
  }, [failure]);

  useLayoutEffect(() => {
    if (panel !== "Prompt link") return;
    setResult(undefined);
    return () => {
      copyRequest.current++;
    };
  }, [panel, draft, draftGeneration]);

  useLayoutEffect(() => {
    const candidates = neighbors.current;
    neighbors.current = null;
    const panel = panelRef.current;
    if (!candidates || !panel || document.activeElement !== document.body) return;
    const neighbor = candidates.find((row) => row.isConnected) ?? panel.querySelector(".stash-row");
    const toggle = neighbor?.querySelector<HTMLButtonElement>(".stash-toggle");
    (toggle ?? cancel.current ?? panel.querySelector("button"))?.focus();
  }, [stash]);

  useLayoutEffect(() => {
    if (!review) return;
    const panel = panelRef.current;
    const button = cancel.current;
    if (!button || !panel) {
      panel
        ?.querySelector('.stash-toggle[aria-expanded="true"]')
        ?.parentElement?.scrollIntoView({ block: "nearest" });
      return;
    }
    button.focus();
    button.scrollIntoView({ block: "nearest" });
    // A sidebar opening can rewrap the prompt after focus has already moved.
    const observer = new ResizeObserver(() => {
      const focused = document.activeElement;
      if (focused && button.parentElement?.contains(focused))
        focused.scrollIntoView({ block: "nearest" });
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [review]);

  function append(text: string) {
    setDraft(id, draft ? draft + "\n\n" + text : text);
    close();
    input()?.focus();
  }
  async function edit(button: HTMLButtonElement, action: StashAction) {
    if (busy) return;
    attempt.current = action;
    returnFocus.current = button;
    setSaving(true);
    setFailure("");
    try {
      await host.platform.remote.request({ type: "thread", threadId: id, handoffPosition, action });
      if (attempt.current !== action) return;
      // A patch can remove the row before this reply. Never redirect the next Enter.
      if (
        action.type !== "deleteStashedPrompt" &&
        returnFocus.current === button &&
        button === document.activeElement
      ) {
        setReview(undefined);
        input()?.focus();
      }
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
      returnFocus.current = null;
      setSaving(false);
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
    <div
      className="prompt-panel"
      role="region"
      aria-label={panel}
      ref={panelRef}
      onBlur={() => {
        returnFocus.current = null;
      }}
    >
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
              disabled={!busy && empty}
              tabIndex={empty ? -1 : undefined}
              {...pending}
              onClick={(event) => void edit(event.currentTarget, { type: "stashPrompt", draft })}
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
              <div className="row stash-row" key={item.id} ref={trackRow}>
                {mode === "delete" ? (
                  <>
                    <pre id={textId} dir="auto">
                      {item.text}
                    </pre>
                    <div
                      className="stash-actions"
                      onKeyDown={(event) => {
                        if (event.key !== "Escape") return;
                        event.preventDefault();
                        event.stopPropagation();
                        cancel.current?.focus();
                        setReview(undefined);
                      }}
                    >
                      <button
                        className="text-action"
                        aria-describedby={textId}
                        {...pending}
                        onClick={(event) =>
                          void edit(event.currentTarget, {
                            type: "deleteStashedPrompt",
                            id: item.id,
                          })
                        }
                      >
                        Delete
                      </button>
                      <button
                        ref={cancel}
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
                      onClick={() => {
                        returnFocus.current = null;
                        setReview(mode ? undefined : { id: item.id, mode: "preview" });
                      }}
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
                        {...pending}
                        onClick={(event) =>
                          void edit(event.currentTarget, {
                            type: "restoreStashedPrompt",
                            id: item.id,
                            draft,
                          })
                        }
                      >
                        Add to draft
                      </button>
                      <button
                        className="icon"
                        {...pending}
                        aria-label={`Delete stashed prompt ${index + 1}`}
                        aria-describedby={textId}
                        onClick={() => {
                          if (!busy) setReview({ id: item.id, mode: "delete" });
                        }}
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

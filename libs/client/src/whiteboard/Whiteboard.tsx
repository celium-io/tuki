import * as Dialog from "@radix-ui/react-dialog";
import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Thread } from "../chat/history";
import { useHost } from "../host/host";
import type { Board } from "./Editor";
import { openSketch, type Problem } from "./sketches";
import { Sharing } from "./Sharing";
import { useSharedBoard } from "./shared";
import "./whiteboard.css";

/** Mount with the thread ID as its key. An open board always belongs to one thread. */
export function Whiteboard({
  thread,
  attach,
  close,
  returnFocus,
}: {
  thread: Thread;
  /** False means the composer has no room. Uploads resolve after acknowledgement. */
  attach: (files: File[]) => false | Promise<boolean>;
  close: () => void;
  returnFocus: () => void;
}) {
  const host = useHost();
  const [sharing, setSharing] = useState(false);
  const shared = useSharedBoard(thread.id, sharing);
  const [discard, setDiscard] = useState<"close" | "attached">();
  const [problem, setProblem] = useState<Problem>();
  const [sketch] = useState(() => openSketch(host, thread.id, setProblem));
  const [editor, setEditor] = useState<typeof import("./Editor")>();
  const [failure, setFailure] = useState<"open" | "draw" | "full" | "paste" | "upload">();
  const [attaching, setAttaching] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [localEmpty, setEmpty] = useState(!sketch.elements.length);
  const empty = shared.shared ? !shared.scene.length : localEmpty;
  const locked =
    shared.shared &&
    (shared.view?.access !== "edit" || attaching || shared.busy || !!shared.problem);
  const canShare =
    host.platform.board && host.platform.capabilities.editDocument && !thread.transient;
  const [version, setVersion] = useState(0);
  const board = useRef<Board>(undefined);
  const attempt = useRef(0);
  const mounted = useRef(true);

  function load() {
    setFailure(undefined);
    import("./Editor").then(
      (loaded) => mounted.current && setEditor(loaded),
      () => mounted.current && setFailure("open"),
    );
  }
  useEffect(() => {
    mounted.current = true;
    load();
    window.addEventListener("pagehide", sketch.flush);
    return () => {
      mounted.current = false;
      window.removeEventListener("pagehide", sketch.flush);
      sketch.flush();
    };
  }, [sketch]);

  function finish() {
    // Stay open the first time a save fails, so nobody loses changes without a notice.
    if (sketch.flush() && !problem) setAttaching(false);
    else close();
  }
  function leave() {
    if (uploading) return;
    if (attaching) {
      attempt.current++;
      setAttaching(false);
    }
    if (shared.dirty) {
      setDiscard("close");
      return;
    }
    if (sharing) {
      if (shared.busy) return;
      if (!shared.shared) shared.reset();
      setSharing(false);
      return;
    }
    finish();
  }
  useEffect(() => {
    // Android's back button closes the board before anything behind it.
    function back(event: Event) {
      event.preventDefault();
      event.stopImmediatePropagation();
      leave();
    }
    window.addEventListener("tuki-back", back, true);
    return () => window.removeEventListener("tuki-back", back, true);
  });

  async function attachSnapshot() {
    if (!editor || attaching || empty) return;
    setDiscard(undefined);
    const own = ++attempt.current;
    sketch.flush();
    setFailure(undefined);
    setAttaching(true);
    try {
      // The editor changes elements in place. Copy them so later edits stay out of the picture.
      const file = await editor.drawSnapshot(
        structuredClone(shared.shared ? shared.scene : sketch.elements),
      );
      // Another thread can open meanwhile. `attach` still belongs to the one that asked.
      if (own !== attempt.current) return;
      const upload = attach([file]);
      if (!mounted.current) return;
      if (upload) {
        // Once handed to the composer the upload cannot be recalled.
        setUploading(true);
        const confirmed = await upload;
        if (!mounted.current) return;
        setUploading(false);
        if (!confirmed) {
          setAttaching(false);
          setFailure("upload");
          return;
        }
        if (shared.dirty) {
          setAttaching(false);
          setDiscard("attached");
          return;
        }
        return finish();
      }
      setFailure("full");
      setAttaching(false);
    } catch (error) {
      if (own !== attempt.current) return;
      if (!mounted.current) return host.report(error);
      setFailure("draw");
      setUploading(false);
      setAttaching(false);
    }
  }

  return (
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog whiteboard"
          // Escape clears a selection here. In the workspace it would stop the agent.
          onEscapeKeyDown={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
          onKeyDown={(event) => event.stopPropagation()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus();
          }}
        >
          <header className="row" inert={sharing}>
            <div>
              <Dialog.Title>Whiteboard</Dialog.Title>
              <Dialog.Description>
                {shared.shared
                  ? shared.dirty
                    ? "Unsaved edits"
                    : shared.view?.access === "view"
                      ? "Shared · View only"
                      : "Shared board"
                  : shared.view?.state === "unavailable"
                    ? "Owner offline or access ended. Showing your private sketch."
                    : shared.view?.state === "pending"
                      ? "Waiting for access. Showing your private sketch."
                      : thread.transient
                        ? "Only on this device. Attach it or type a message to keep it with this thread."
                        : "Private on this device."}
              </Dialog.Description>
            </div>
            <div className="spacer" />
            {canShare && (
              <button
                type="button"
                className="soft-btn"
                disabled={attaching || shared.busy || shared.dirty}
                onClick={() => {
                  if (!shared.shared) void shared.run({ type: "read" });
                  setSharing(!sharing);
                }}
              >
                {shared.shared ? "Access" : "Share"}
              </button>
            )}
            {shared.shared && (
              <button
                type="button"
                className="soft-btn"
                disabled={shared.busy || attaching || shared.dirty}
                onClick={() => {
                  shared.reset();
                  setSharing(false);
                }}
              >
                Private sketch
              </button>
            )}
            {shared.shared && shared.dirty && shared.view && (
              <button
                type="button"
                className="primary-btn"
                disabled={locked || attaching}
                onClick={() => {
                  setDiscard(undefined);
                  void shared.run({
                    type: "save",
                    revision: shared.view!.revision,
                    elements: structuredClone([...shared.scene]),
                  });
                }}
              >
                Save changes
              </button>
            )}
            <button
              type="button"
              className="soft-btn"
              disabled={!editor || empty || attaching || locked || sharing}
              onClick={(event) => {
                if (board.current && editor) {
                  editor.clearBoard(board.current);
                  event.currentTarget
                    .closest(".whiteboard")
                    ?.querySelector<HTMLElement>(".excalidraw")
                    ?.focus();
                }
              }}
            >
              Clear
            </button>
            <button type="button" className="soft-btn" disabled={uploading} onClick={leave}>
              {attaching && !uploading ? "Cancel" : "Close"}
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={!editor || empty || attaching || shared.busy}
              onClick={() => void attachSnapshot()}
            >
              {attaching ? "Attaching…" : "Attach to message"}
            </button>
          </header>
          {sharing && (
            <Sharing
              board={shared}
              local={sketch.elements}
              done={() => {
                if (!shared.shared) shared.reset();
                setSharing(false);
              }}
            />
          )}
          {shared.problem && !sharing && (
            <div className="whiteboard-notice row" role="alert">
              {shared.problem}
              <button
                type="button"
                className="soft-btn"
                onClick={() => {
                  setDiscard(undefined);
                  void shared.run({ type: "read" });
                }}
              >
                {shared.dirty ? "Discard edits and reload" : "Reload"}
              </button>
            </div>
          )}
          {discard && shared.dirty && (
            <div className="whiteboard-notice row" role="alert">
              {discard === "attached" && "Picture attached to the draft. "}Close without saving
              shared edits?
              <button
                type="button"
                className="soft-btn"
                onClick={() => {
                  setDiscard(undefined);
                }}
              >
                Keep editing
              </button>
              <button type="button" className="soft-btn" onClick={finish}>
                Discard and close
              </button>
            </div>
          )}
          {!shared.shared && problem === "changed" && (
            <div className="whiteboard-notice row" role="alert">
              <span>This sketch changed in another window. Closing keeps that version.</span>
              <button
                type="button"
                className="soft-btn"
                onClick={() => {
                  sketch.reload();
                  setEmpty(!sketch.elements.length);
                  setVersion((previous) => previous + 1);
                }}
              >
                Open that version
              </button>
              <button type="button" className="soft-btn" onClick={sketch.keep}>
                Keep this one
              </button>
            </div>
          )}
          {!shared.shared && problem === "failed" && (
            <div className="whiteboard-notice row" role="alert">
              Your latest changes are not saved because this browser’s storage is full or blocked.
              {!empty && " Attach the sketch to keep a copy."}
            </div>
          )}
          {failure === "draw" && (
            <div className="whiteboard-notice row" role="alert">
              Could not create the picture. Your sketch is unchanged. Try again.
            </div>
          )}
          {failure === "upload" && (
            <div className="whiteboard-notice row" role="alert">
              Could not confirm the attachment. Check the draft before retrying. Your edits are
              still here.
            </div>
          )}
          {failure === "full" && (
            <div className="whiteboard-notice row" role="alert">
              The message has no room for the picture. Close the whiteboard and remove a file first.
            </div>
          )}
          {failure === "paste" && (
            <div className="whiteboard-notice row" role="alert">
              The whiteboard holds shapes and text. Attach pictures and tables to the message
              instead.
            </div>
          )}
          {editor ? (
            <editor.Editor
              key={shared.shared ? "server-" + shared.generation : version}
              readOnly={locked || sharing}
              elements={shared.shared ? shared.scene : sketch.elements}
              onReady={(ready) => (board.current = ready)}
              onRefuse={() => setFailure("paste")}
              onChange={(elements) => {
                setFailure(undefined);
                if (shared.shared) {
                  if (!locked && !sharing) {
                    setDiscard(undefined);
                    shared.edit(elements);
                  }
                  return;
                }
                sketch.change(elements);
                setEmpty(!elements.length);
              }}
            />
          ) : failure === "open" ? (
            <div className="whiteboard-opening" role="alert">
              <p>Could not open the whiteboard. Check your connection to Tuki.</p>
              <button type="button" className="soft-btn" onClick={load}>
                Try again
              </button>
            </div>
          ) : (
            <p className="whiteboard-opening" role="status">
              <LoaderCircle className="spin" />
              Opening whiteboard…
            </p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

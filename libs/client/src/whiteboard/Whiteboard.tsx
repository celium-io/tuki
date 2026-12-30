import * as Dialog from "@radix-ui/react-dialog";
import { LoaderCircle } from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import type { Thread } from "../chat/history";
import { useUnsavedWarning } from "../host/editorDrafts";
import { useHost } from "../host/host";
import type { Board, Refusal } from "./Editor";
import { addCopies, clipboardText } from "./shapes";
import { openSketch, type Problem } from "./sketches";
import { Sharing } from "./Sharing";
import { lostText, useBoardUpdates, useSharedBoard, type Lost } from "./shared";
import "./whiteboard.css";

/** A header or notice that changes height would move the canvas under the pointer. */
const Steady = memo(
  ({ children }: { hold: boolean; children: ReactNode }) => children,
  (_, next) => next.hold,
);

const lostTitle: Partial<Record<Lost, string>> = {
  offline: "Owner offline",
  connection: "Connection lost",
};

const refusals: Record<Refusal, string> = {
  picture:
    "The whiteboard holds shapes and text. Attach pictures and tables to the message instead.",
  changed: "Pasted without links, frames or attached data. The whiteboard holds shapes and text.",
  unsupported: "The whiteboard holds shapes and text. Nothing in this paste fits.",
};

/** Mount with the thread ID as its key. An open board always belongs to one thread. */
export function Whiteboard({
  thread,
  attach,
  close,
  returnFocus,
  access = false,
}: {
  thread: Thread;
  /** False means the composer has no room. Uploads resolve after acknowledgement. */
  attach: (files: File[]) => false | Promise<boolean>;
  close: () => void;
  returnFocus: () => void;
  /** Open with the access controls in front. */
  access?: boolean;
}) {
  const host = useHost();
  const canShare =
    !!host.platform.board && !!host.platform.capabilities.editDocument && !thread.transient;
  const [sharing, setSharing] = useState(access && canShare);
  const { server, ...shared } = useSharedBoard(thread.id);
  const { open, dirty, conflict, lost } = shared;
  const state = shared.status?.state;
  // A thread reopens the board it showed last, or the one with unsaved changes.
  const [showing, setShowing] = useState<"private" | "shared">(
    canShare && (server.record.open || server.record.unsaved) ? "shared" : "private",
  );
  const onShared = showing === "shared";
  const [requested, setRequested] = useState(false);
  useBoardUpdates(server, canShare && (onShared || sharing || state === "pending"));
  useEffect(() => {
    // Offer a board that already exists without leaving the private sketch.
    if (canShare) void server.refresh();
  }, [canShare, server]);
  useEffect(() => {
    if (state === "pending") {
      setRequested(true);
      server.record.remember(true);
    }
    if (dirty) return;
    if (state === "private") server.record.remember(false);
    // The private sketch stays available until the owner answers.
    if (state === "private" || state === "pending") setShowing("private");
  }, [state, dirty, server]);
  function showShared() {
    server.record.remember(true);
    setRequested(false);
    setShowing("shared");
  }
  useEffect(() => {
    if (sharing && open) showShared();
  }, [sharing, open]);
  function showPrivate() {
    server.record.remember(false);
    setShowing("private");
  }
  const [discard, setDiscard] = useState<"close" | "attached">();
  const [problem, setProblem] = useState<Problem>();
  useUnsavedWarning(!!problem);
  const [sketch] = useState(() => openSketch(host, thread.id, setProblem));
  const [editor, setEditor] = useState<typeof import("./Editor")>();
  const [failure, setFailure] = useState<"open" | "draw" | "full" | "upload" | "keep" | Refusal>();
  const [copy, setCopy] = useState<{
    drawing: string | undefined;
    status: "pending" | "copied" | "failed";
  }>();
  const [attaching, setAttaching] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [localEmpty, setEmpty] = useState(!sketch.elements.length);
  const empty = onShared ? !shared.scene.length : localEmpty;
  const editable = open?.access === "edit" && !lost;
  // Never lock shapes that are not saved. Their author can still copy or keep them.
  const locked = onShared && ((!dirty && !editable) || attaching);
  const [drawing, setDrawing] = useState(false);
  useEffect(() => {
    if (!drawing) return;
    // The editor finishes the shape in its own listener first.
    const finish = () => void setTimeout(() => mounted.current && setDrawing(false));
    const events = ["pointerup", "pointercancel", "blur"] as const;
    for (const event of events) window.addEventListener(event, finish);
    return () => {
      for (const event of events) window.removeEventListener(event, finish);
    };
  }, [drawing]);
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

  function finish(reason: "close" | "attached") {
    if (!sketch.flush()) return close();
    setAttaching(false);
    setDiscard(reason);
  }
  function leave() {
    if (uploading) return;
    if (attaching) {
      attempt.current++;
      setAttaching(false);
    }
    if (dirty) {
      setDiscard("close");
      return;
    }
    if (sharing) {
      if (!shared.busy) closeAccess();
      return;
    }
    finish(discard ?? "close");
  }
  function closeAccess() {
    server.clearProblem();
    setSharing(false);
  }
  function openSketchAgain() {
    setEmpty(!sketch.elements.length);
    setVersion((previous) => previous + 1);
  }
  async function copyChanges() {
    setFailure(undefined);
    const pending = { drawing: open?.drawing, status: "pending" } as const;
    setCopy(pending);
    let status: "copied" | "failed";
    try {
      await navigator.clipboard.writeText(clipboardText(server.changes()));
      status = "copied";
    } catch {
      status = "failed";
    }
    // An edit clears the attempt and a retry replaces it, even for the same shapes.
    setCopy((current) => (current === pending ? { ...pending, status } : current));
  }
  /** Saves the whole drawing beside the private sketch before dropping the edits. */
  function keepPrivately() {
    setCopy(undefined);
    setFailure(undefined);
    // Another window can have saved a newer private sketch.
    if (sketch.flush() || !sketch.reload()) return setFailure("keep");
    // Drawing does not render this component, so its copy of the scene can be old.
    const saved = sketch.saveCopy(addCopies(sketch.elements, server.state.scene));
    openSketchAgain();
    if (!saved) return setFailure("keep");
    showPrivate();
    server.discard();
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
        structuredClone(onShared ? server.state.scene : sketch.elements),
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
        if (server.state.dirty) {
          setAttaching(false);
          setDiscard("attached");
          return;
        }
        return finish("attached");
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

  const description = onShared
    ? shared.saving
      ? "Saving…"
      : dirty
        ? "Unsaved changes"
        : !open
          ? "Shared board"
          : lost
            ? (lostTitle[lost] ?? "Not available") + " · View only"
            : open.access === "view"
              ? "Shared · View only"
              : "Shared board"
    : state === "pending"
      ? "Waiting for access. Showing your private sketch."
      : requested && open
        ? "Access approved. Showing your private sketch."
        : thread.transient
          ? "Only on this device. Attach it or type a message to keep it with this thread."
          : "Private on this device.";
  const canSave = dirty && editable && !conflict && !shared.saving && !attaching;
  const saveButton = (label: string, className: string) => (
    <button
      type="button"
      className={className}
      disabled={!canSave}
      onClick={() => {
        setDiscard(undefined);
        setCopy(undefined);
        void server.save();
      }}
    >
      {label}
    </button>
  );
  const copyStatus = copy && copy.drawing === open?.drawing ? copy.status : undefined;
  const recover = !!shared.scene.length && (
    <>
      {server.changes().length > 0 && (
        <button type="button" className="soft-btn" onClick={copyChanges}>
          {copyStatus === "pending"
            ? "Copying…"
            : copyStatus === "copied"
              ? "Copied"
              : "Copy my changes"}
        </button>
      )}
      <button type="button" className="soft-btn" disabled={shared.saving} onClick={keepPrivately}>
        Keep in private sketch
      </button>
    </>
  );
  const discardButton = (label: string) => (
    <button
      type="button"
      className="soft-btn"
      disabled={shared.saving}
      onClick={() => {
        setDiscard(undefined);
        setCopy(undefined);
        server.discard();
      }}
    >
      {label}
    </button>
  );
  const { issue } = shared;
  const notice =
    !onShared || !dirty || sharing ? null : conflict ? (
      <>
        <span>Someone else saved a newer version. Your changes are only on this device.</span>
        {recover}
        {discardButton("Discard mine and open latest")}
      </>
    ) : lost ? (
      <>
        <span>{lostText[lost]} Your changes are only on this device.</span>
        {recover}
      </>
    ) : open?.access !== "edit" ? (
      <>
        <span>You can no longer edit this board. Your changes are only on this device.</span>
        {recover}
        {discardButton("Discard my changes")}
      </>
    ) : issue ? (
      <>
        <span>{issue.message}</span>
        {issue.id && (
          <button
            type="button"
            className="soft-btn"
            onClick={() => board.current && editor?.showShape(board.current, issue.id!)}
          >
            Show shape
          </button>
        )}
        {issue.removable && (
          <button
            type="button"
            className="soft-btn"
            onClick={() => board.current && editor?.makePlain(board.current)}
          >
            Remove what can’t be shared
          </button>
        )}
      </>
    ) : shared.problem ? (
      <>
        <span>Could not save. {shared.problem} Your changes are only on this device.</span>
        {saveButton("Try again", "soft-btn")}
        {recover}
      </>
    ) : null;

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
          onPointerDownCapture={(event) => {
            if (event.target instanceof HTMLCanvasElement) setDrawing(true);
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus();
          }}
        >
          <Steady hold={drawing}>
            <header className="row" inert={sharing}>
              <div>
                <Dialog.Title>Whiteboard</Dialog.Title>
                <Dialog.Description>{description}</Dialog.Description>
              </div>
              <div className="spacer" />
              {canShare && (
                <button
                  type="button"
                  className="soft-btn"
                  disabled={attaching || shared.saving || dirty}
                  onClick={() => setSharing(true)}
                >
                  {onShared ? "Access" : "Share"}
                </button>
              )}
              {onShared ? (
                <button
                  type="button"
                  className="soft-btn"
                  disabled={attaching || shared.saving || dirty}
                  onClick={showPrivate}
                >
                  Private sketch
                </button>
              ) : (
                (open || state === "unavailable") && (
                  <button
                    type="button"
                    className={requested ? "primary-btn" : "soft-btn"}
                    disabled={attaching}
                    onClick={showShared}
                  >
                    Open shared board
                  </button>
                )
              )}
              {onShared &&
                (dirty || open?.access === "edit") &&
                saveButton("Save changes", "primary-btn")}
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
                disabled={!editor || empty || attaching || shared.saving}
                onClick={() => void attachSnapshot()}
              >
                {attaching ? "Attaching…" : "Attach to message"}
              </button>
            </header>
          </Steady>
          {sharing && (
            <Sharing server={server} state={shared} local={sketch.elements} done={closeAccess} />
          )}
          <Steady hold={drawing}>
            {notice && (
              <div className="whiteboard-notice row" role="alert">
                {notice}
                {copyStatus === "failed" && (
                  <span>
                    Could not copy your changes. Choose Copy my changes to retry or Keep in private
                    sketch.
                  </span>
                )}
              </div>
            )}
            {discard && dirty && (
              <div className="whiteboard-notice row" role="alert">
                {discard === "attached" && "Picture attached to the draft. "}Close without saving
                shared edits?
                <button type="button" className="soft-btn" onClick={() => setDiscard(undefined)}>
                  Keep editing
                </button>
                <button
                  type="button"
                  className="soft-btn"
                  disabled={shared.saving}
                  onClick={() => {
                    server.discard();
                    finish(discard);
                  }}
                >
                  Discard and close
                </button>
              </div>
            )}
            {onShared && dirty && shared.unstored && (
              <div className="whiteboard-notice row" role="alert">
                {shared.unstored === "changed"
                  ? "Another window has unsaved changes on this board. Save yours before you close it or open another thread."
                  : "This browser’s storage is full or blocked. Save your changes before you close this board or open another thread."}
              </div>
            )}
            {problem && (
              <div className="whiteboard-notice row" role="alert">
                {discard === "attached" && !dirty && "Picture attached to the draft. "}
                {problem === "changed" ? (
                  <>
                    <span>
                      {onShared
                        ? "Your private sketch changed in another window. Choose which private version to keep."
                        : "This sketch changed in another window. Discarding keeps that version."}
                    </span>
                    <button
                      type="button"
                      className="soft-btn"
                      onClick={() => {
                        if (sketch.reload()) {
                          setDiscard(undefined);
                          openSketchAgain();
                        }
                      }}
                    >
                      {onShared ? "Discard my private edits" : "Open that version"}
                    </button>
                    <button type="button" className="soft-btn" onClick={sketch.keep}>
                      {onShared ? "Replace saved private sketch" : "Keep this one"}
                    </button>
                  </>
                ) : (
                  <>
                    <span>
                      Your private sketch is not saved because this browser’s storage is full or
                      blocked.
                      {!onShared && !localEmpty && " Attach the sketch to keep a copy."}
                    </span>
                    <button type="button" className="soft-btn" onClick={sketch.flush}>
                      Retry save
                    </button>
                  </>
                )}
                {discard && !dirty && !attaching && (
                  <>
                    <button
                      type="button"
                      className="soft-btn"
                      onClick={() => setDiscard(undefined)}
                    >
                      Keep editing
                    </button>
                    <button
                      type="button"
                      className="soft-btn"
                      onClick={() => {
                        sketch.discard();
                        close();
                      }}
                    >
                      Discard private edits and close
                    </button>
                  </>
                )}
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
                The message has no room for the picture. Close the whiteboard and remove a file
                first.
              </div>
            )}
            {failure === "keep" && dirty && (
              <div className="whiteboard-notice row" role="alert">
                Could not save the private sketch. Your changes are still on the shared board here.
              </div>
            )}
            {(failure === "picture" || failure === "changed" || failure === "unsupported") && (
              <div className="whiteboard-notice row" role="alert">
                {refusals[failure]}
              </div>
            )}
          </Steady>
          {onShared && !open ? (
            <div className="whiteboard-opening" role={lost ? "alert" : "status"}>
              {lost ? (
                <p>{lostText[lost]}</p>
              ) : (
                <>
                  <LoaderCircle className="spin" />
                  Opening shared board…
                </>
              )}
            </div>
          ) : editor ? (
            <editor.Editor
              key={onShared ? "shared-" + shared.opened : version}
              readOnly={locked || sharing}
              elements={onShared ? shared.scene : sketch.elements}
              incoming={onShared ? shared.incoming : undefined}
              onLoad={onShared ? server.loaded : undefined}
              onReady={(ready) => (board.current = ready)}
              onRefuse={setFailure}
              onChange={(elements) => {
                setFailure(undefined);
                setCopy(undefined);
                if (onShared) {
                  if (!locked && !sharing) {
                    setDiscard(undefined);
                    server.edit(elements);
                  }
                  return;
                }
                setDiscard(undefined);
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

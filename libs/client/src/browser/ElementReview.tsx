import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BrowserElement, BrowserShot, PromptImage } from "@tuki/protocol";
import { useDiscard } from "../host/editorDrafts";
import { browser } from "./client";

type Point = { x: number; y: number };
export type AddFeedback = (text: string, image: PromptImage) => Promise<void>;
type Selection = { point: Point; element: BrowserElement; data: string };

async function markedCrop(shot: BrowserShot, element: BrowserElement) {
  const image = new Image();
  image.src = "data:image/png;base64," + shot.data;
  await image.decode();
  const sx = image.naturalWidth / element.width;
  const sy = image.naturalHeight / element.height;
  const x = Math.max(0, Math.floor((element.left - 56) * sx));
  const y = Math.max(0, Math.floor((element.top - 56) * sy));
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(image.naturalWidth, Math.ceil((element.right + 56) * sx)) - x;
  canvas.height = Math.min(image.naturalHeight, Math.ceil((element.bottom + 56) * sy)) - y;
  const ctx = canvas.getContext("2d");
  if (!ctx || !canvas.width || !canvas.height) throw new Error("Image unavailable");
  ctx.drawImage(image, -x, -y);
  const left = Math.max(3, element.left * sx - x - 4);
  const top = Math.max(3, element.top * sy - y - 4);
  const width = Math.min(canvas.width - 3, element.right * sx - x + 4) - left;
  const height = Math.min(canvas.height - 3, element.bottom * sy - y + 4) - top;
  ctx.strokeStyle = "white";
  ctx.lineWidth = 5;
  ctx.strokeRect(left, top, width, height);
  ctx.strokeStyle = "#bb265a";
  ctx.lineWidth = 3;
  ctx.strokeRect(left, top, width, height);
  ctx.fillStyle = "#bb265a";
  ctx.beginPath();
  const cx = Math.min(canvas.width - 11, left + width),
    cy = Math.max(11, top);
  ctx.arc(cx, cy, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "white";
  ctx.textAlign = "center";
  ctx.font = "bold 13px sans-serif";
  ctx.fillText("1", cx, cy + 4);
  const result = canvas.toDataURL();
  if (!result.startsWith("data:image/png;base64,")) throw new Error("Capture unavailable");
  return result;
}

export function ElementReview({
  tab,
  shot,
  revision,
  stale,
  zoom,
  add,
  close,
}: {
  tab: string;
  shot: BrowserShot;
  revision: string;
  stale: boolean;
  zoom: number;
  add: AddFeedback;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [point, setPoint] = useState<Point>({ x: 0.5, y: 0.5 });
  const [hover, setHover] = useState<BrowserElement | null>(null);
  const [choice, setChoice] = useState<Selection>();
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  // A native modal makes portals outside it inert.
  const guard = useDiscard(note.length > 0, false, { container: dialog, returnFocus: input });
  const outdated = stale || invalid;
  const currentReview = useRef(true);
  useLayoutEffect(() => {
    currentReview.current = !outdated;
  }, [outdated]);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (choice || busy || outdated) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void browser.element(tab, point.x, point.y).then(
        (hit) => {
          if (stale) return;
          if (hit.revision !== revision) setInvalid(true);
          else setHover(hit.element);
        },
        () => {
          if (!stale) setHover(null);
        },
      );
    }, 65);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [tab, point, choice, busy, outdated, revision]);
  const context =
    choice &&
    choice.element.kind +
      " · Viewport " +
      choice.element.width +
      " × " +
      choice.element.height +
      " CSS px · " +
      Math.round(zoom * 100) +
      "% zoom";
  async function select(at: Point) {
    if (busy || outdated) return;
    setBusy(true);
    setError("");
    try {
      const hit = await browser.element(tab, at.x, at.y);
      if (!dialog.current?.open || !currentReview.current) return;
      const element = hit.element;
      if (
        hit.revision !== revision ||
        (choice && JSON.stringify(element) !== JSON.stringify(choice.element))
      ) {
        setInvalid(true);
        return;
      }
      if (!element) {
        setError(
          "Choose a visible page element outside form fields, frames and embedded content, or cancel and use Attach screenshot.",
        );
        return;
      }
      if (!choice) {
        const data = await markedCrop(shot, element);
        setChoice({ point: at, element, data });
        return;
      }
      const { data } = choice;
      setSaving(true);
      try {
        await add(context + "\n" + note.trim(), {
          name: element.kind + ".png",
          mimeType: "image/png",
          data: data.slice(data.indexOf(",") + 1),
        });
        close();
      } catch (reason) {
        setError(
          reason instanceof Error ? reason.message : "Check your draft before trying again.",
        );
      } finally {
        setSaving(false);
      }
    } catch {
      setError("Could not check the page. Try again after it loads.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="bp-feedback"
      aria-label="Comment on element"
      ref={dialog}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) guard.confirm(close);
      }}
    >
      <header>
        <strong>Comment on element</strong>
        <span>Private until added to the draft</span>
      </header>
      {choice ? (
        <>
          <img className="bp-crop" alt="Marked screenshot" src={choice.data} />
          <p>{context}</p>
          <label>
            What should change?
            <textarea
              ref={input}
              autoFocus
              rows={3}
              value={note}
              disabled={busy}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          <p>Check the crop for private details. Other viewers can see the draft.</p>
        </>
      ) : (
        <>
          <p id="pick-help">
            Select on the frozen page, or use the arrow keys and Enter. Escape cancels.
          </p>
          <button
            type="button"
            disabled={outdated}
            className="bp-pick"
            aria-label="Select an element"
            aria-describedby="pick-help"
            onPointerMove={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setPoint({
                x: (event.clientX - rect.left) / rect.width,
                y: (event.clientY - rect.top) / rect.height,
              });
            }}
            onKeyDown={(event) => {
              const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
              const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
              if (!dx && !dy) return;
              event.preventDefault();
              const step = event.shiftKey ? 1 : 12;
              const move = (n: number) => Math.max(0.001, Math.min(0.999, n));
              setPoint({
                x: move(point.x + (dx * step) / event.currentTarget.clientWidth),
                y: move(point.y + (dy * step) / event.currentTarget.clientHeight),
              });
            }}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              void select(
                event.detail
                  ? {
                      x: (event.clientX - rect.left) / rect.width,
                      y: (event.clientY - rect.top) / rect.height,
                    }
                  : point,
              );
            }}
          >
            <img draggable={false} alt="" src={"data:image/png;base64," + shot.data} />
            {hover && (
              <span
                className="bp-highlight"
                style={{
                  left: (hover.left / hover.width) * 100 + "%",
                  top: (hover.top / hover.height) * 100 + "%",
                  width: ((hover.right - hover.left) / hover.width) * 100 + "%",
                  height: ((hover.bottom - hover.top) / hover.height) * 100 + "%",
                }}
              />
            )}
            <span
              className="bp-point"
              style={{ left: point.x * 100 + "%", top: point.y * 100 + "%" }}
            />
          </button>
          <p role="status">{busy ? "Checking selection…" : (hover?.kind ?? "Choose an element")}</p>
        </>
      )}
      {outdated ? (
        <p role="alert">The page changed. Copy any notes, cancel and select the element again.</p>
      ) : (
        error && <p role="alert">{error}</p>
      )}
      <footer>
        <button disabled={saving} onClick={() => guard.confirm(close)}>
          Cancel
        </button>
        {choice && (
          <button
            className="bp-add"
            disabled={busy || outdated || !note.trim()}
            onClick={() => void select(choice.point)}
          >
            Add to shared draft
          </button>
        )}
      </footer>
      {guard.dialog}
    </dialog>
  );
}

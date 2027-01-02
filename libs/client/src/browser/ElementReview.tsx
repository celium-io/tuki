import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  BrowserDetailKind,
  BrowserElement,
  BrowserShot,
  BrowserSurface,
  PromptImage,
} from "@tuki/protocol";
import { useDiscard } from "../host/editorDrafts";
import { browser } from "./client";
import { adjustment, changes, StyleReview, type Adjustment } from "./StyleReview";

type Point = { x: number; y: number };
export type AddFeedback = (text: string, images: PromptImage[]) => Promise<void>;
type Selection = {
  style?: Adjustment;
  text?: string;
  selector?: string;
  number: number;
  note: string;
  point: Point;
  element: BrowserElement;
  data: string;
};

async function markedCrop(shot: BrowserShot, element: BrowserElement, number: number) {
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
  ctx.fillText(String(number), cx, cy + 4);
  const result = canvas.toDataURL();
  if (!result.startsWith("data:image/png;base64,")) throw new Error("Capture unavailable");
  return result;
}

export function ElementReview({
  tab,
  area: initialArea = false,
  attachments = [],
  surface,
  shot,
  revision,
  stale,
  zoom,
  add,
  close,
}: {
  tab: string;
  area?: boolean;
  attachments?: readonly PromptImage[];
  surface: BrowserSurface;
  shot: BrowserShot;
  revision: string;
  stale: boolean;
  zoom: number;
  add: AddFeedback;
  close: () => void;
}) {
  const [area, setArea] = useState(initialArea);
  const dialog = useRef<HTMLDialogElement>(null);
  const [point, setPoint] = useState<Point>({ x: 0.5, y: 0.5 });
  const [corner, setCorner] = useState<Point>();
  const press = useRef<Point | undefined>(undefined);
  const [hover, setHover] = useState<BrowserElement | null>(null);
  const [comments, setComments] = useState<Selection[]>([]);
  const nextNumber = useRef(1);
  const [selected, setSelected] = useState<number>();
  const choice = comments.find((item) => item.number === selected);
  const note = choice?.note ?? "";
  function update(patch: Partial<Selection>) {
    setComments((items) =>
      items.map((item) => (item.number === selected ? { ...item, ...patch } : item)),
    );
  }
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const remaining = 8 - attachments.length - comments.length;
  const tooLarge =
    remaining < 0 ||
    comments.reduce(
      (n, c) => n + c.data.length - "data:image/png;base64,".length,
      attachments.reduce((n, a) => n + a.data.length, 0),
    ) >
      12 * 1024 * 1024;
  const saving = busy && !!choice;
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  // A native modal makes portals outside it inert.
  const guard = useDiscard(
    comments.some((item) => item.note.length > 0 || changes(item.style).length > 0),
    false,
    { container: dialog, returnFocus: input },
  );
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
    if (area || choice || busy || outdated) return;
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
  }, [area, tab, point, choice, busy, outdated, revision]);
  function describe(item: Selection) {
    return (
      item.element.kind +
      " · Viewport " +
      item.element.width +
      " × " +
      item.element.height +
      " CSS px · " +
      Math.round(zoom * 100) +
      "% zoom"
    );
  }
  function choose(number?: number) {
    setError("");
    setSelected(number);
    setCorner(undefined);
    setHover(null);
    requestAnimationFrame(() =>
      dialog.current
        ?.querySelector<HTMLElement>(number ? ".bp-feedback textarea" : ".bp-pick")
        ?.focus(),
    );
  }
  async function preview(item: Selection, kind: BrowserDetailKind) {
    if (busy || outdated) return;
    setError("");
    if (item[kind]) {
      update({ [kind]: undefined });
      return;
    }
    setBusy(true);
    try {
      const hit = await browser.element(tab, item.point.x, item.point.y, false, {
        kind,
        key: item.element.key,
        revision,
      });
      if (!dialog.current?.open || !currentReview.current) return;
      if (
        hit.revision !== revision ||
        JSON.stringify(hit.element) !== JSON.stringify(item.element)
      ) {
        setInvalid(true);
        return;
      }
      if (!hit.detail) {
        setError("No verified " + kind + " available for this element.");
        return;
      }
      if (kind === "style") update({ style: adjustment(hit.detail) });
      else update({ [kind]: hit.detail });
    } catch {
      setError("Could not check the element. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const prefix = (item: Selection) =>
    comments.length > 1 || item.number !== 1 ? item.number + ". " : "";
  function feedback(item: Selection) {
    const lines = [prefix(item) + describe(item)];
    if (item.text) lines.push("Page text (quoted): " + JSON.stringify(item.text));
    if (item.selector) lines.push("Selector: " + item.selector);
    lines.push(...changes(item.style));
    if (item.note.trim()) lines.push(item.note.trim());
    return lines.join("\n");
  }
  async function share() {
    if (busy || outdated) return;
    setBusy(true);
    setError("");
    try {
      for (const item of comments) {
        const hit = await browser.element(tab, item.point.x, item.point.y);
        if (!dialog.current?.open || !currentReview.current) return;
        if (
          hit.revision !== revision ||
          (item.element.kind !== "Area" &&
            JSON.stringify(hit.element) !== JSON.stringify(item.element))
        ) {
          setInvalid(true);
          return;
        }
      }
      const text = comments.map(feedback).join("\n\n");
      await add(
        text,
        comments.map((item) => ({
          name: prefix(item) + item.element.kind + ".png",
          mimeType: "image/png",
          data: item.data.slice(item.data.indexOf(",") + 1),
        })),
      );
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Check your draft before trying again.");
    } finally {
      setBusy(false);
    }
  }
  function rectangle(from: Point, to: Point): BrowserElement {
    const { width, height } = surface;
    return {
      kind: "Area",
      key: "area",
      width,
      height,
      left: Math.floor(Math.min(from.x, to.x) * width),
      top: Math.floor(Math.min(from.y, to.y) * height),
      right: Math.ceil(Math.max(from.x, to.x) * width),
      bottom: Math.ceil(Math.max(from.y, to.y) * height),
    };
  }
  const outline = corner ? rectangle(corner, point) : hover;
  function position(
    event: React.PointerEvent<HTMLButtonElement> | React.MouseEvent<HTMLButtonElement>,
  ) {
    const rect = event.currentTarget.getBoundingClientRect();
    const clamp = (n: number) => Math.max(0, Math.min(0.99999, n));
    return {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    };
  }
  async function select(at: Point, from = corner) {
    if (busy || outdated || choice) return;
    if (area && !from) {
      setCorner(at);
      setPoint(at);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const hit = await browser.element(tab, at.x, at.y);
      if (!dialog.current?.open || !currentReview.current) return;
      const element = area && from ? rectangle(from, at) : hit.element;
      if (
        area &&
        element &&
        (element.right - element.left < 8 || element.bottom - element.top < 8)
      ) {
        setError("Choose a larger area. Select two corners at least 8 pixels apart.");
        return;
      }
      if (hit.revision !== revision) {
        setInvalid(true);
        return;
      }
      if (!element) {
        setError("Choose a visible element outside form fields and unsupported embedded content.");
        return;
      }
      const number = nextNumber.current;
      const data = await markedCrop(shot, element, number);
      if (!dialog.current?.open || !currentReview.current) return;
      nextNumber.current++;
      setComments((items) => [...items, { number, element, point: at, data, note: "" }]);
      choose(number);
    } catch {
      setError("Could not check the page. Try again after it loads.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="bp-feedback"
      aria-label={choice ? "Review browser feedback" : area ? "Mark area" : "Comment on element"}
      ref={dialog}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) guard.confirm(close);
      }}
    >
      <header>
        <strong>
          {choice ? "Review browser feedback" : area ? "Mark area" : "Comment on element"}
        </strong>
        <span>Private until added to the draft</span>
      </header>
      {comments.length > 0 && (
        <nav aria-label="Review comments" className="bp-comments">
          {comments.map((item) => (
            <button
              key={item.number}
              disabled={busy}
              aria-pressed={selected === item.number}
              onClick={() => choose(item.number)}
            >
              {item.number}. {item.element.kind}
            </button>
          ))}
          {choice && (
            <button
              disabled={busy}
              onClick={() => {
                const rest = comments.filter((item) => item !== choice);
                setComments(rest);
                choose(rest.at(-1)?.number);
              }}
            >
              Remove comment {choice.number}
            </button>
          )}
        </nav>
      )}
      {choice ? (
        <>
          <img className="bp-crop" alt="Marked screenshot" src={choice.data} />
          <p>{describe(choice)}</p>
          {choice.element.kind !== "Area" && (
            <div className="bp-details">
              <p>Optional page details are read only when you choose them.</p>
              {choice.style ? (
                <StyleReview
                  review={choice.style}
                  sample={choice.text ?? choice.element.kind}
                  disabled={busy || outdated}
                  update={(style) => update({ style })}
                />
              ) : (
                <button disabled={busy || outdated} onClick={() => void preview(choice, "style")}>
                  Adjust
                </button>
              )}
              {(["text", "selector"] as const).map((kind) => (
                <div key={kind}>
                  <button disabled={busy || outdated} onClick={() => void preview(choice, kind)}>
                    {choice[kind] ? "Remove" : "Include"}{" "}
                    {kind === "text" ? "element text" : "selector"}
                  </button>
                  {choice[kind] && <code dir="auto">{choice[kind]}</code>}
                </div>
              ))}
            </div>
          )}
          <label>
            What should change?
            <textarea
              ref={input}
              autoFocus
              rows={3}
              value={note}
              disabled={busy}
              onChange={(event) => update({ note: event.target.value })}
            />
          </label>
          <p>Check the crop for private details. Other viewers can see the shared draft.</p>
        </>
      ) : (
        <>
          {comments.length > 0 && (
            <button
              className="bp-switch"
              disabled={busy || outdated}
              onClick={() => {
                setArea(!area);
                choose();
              }}
            >
              {area ? "Comment on element" : "Mark area"}
            </button>
          )}
          <p id="pick-help">
            {area
              ? "Drag a box or select two corners. Use the arrow keys and Enter for each corner."
              : "Select on the frozen page, or use the arrow keys and Enter."}{" "}
            Escape cancels.
          </p>
          <button
            type="button"
            disabled={outdated}
            className="bp-pick"
            aria-label={area ? "Select an area" : "Select an element"}
            aria-describedby="pick-help"
            style={{ touchAction: area ? "none" : undefined }}
            onPointerDown={(event) => {
              if (!area || !event.isPrimary || event.button !== 0 || busy) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              const at = position(event);
              press.current = corner;
              setCorner(corner ?? at);
              setPoint(at);
            }}
            onPointerMove={(event) => {
              if (event.isPrimary) setPoint(position(event));
            }}
            onPointerCancel={() => setCorner(undefined)}
            onPointerUp={(event) => {
              if (!area || !event.isPrimary || event.button !== 0 || !corner) return;
              const at = position(event);
              const box = rectangle(corner, at);
              if (press.current || box.right - box.left >= 8 || box.bottom - box.top >= 8)
                void select(at);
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
              if (!event.detail || !area) void select(event.detail ? position(event) : point);
            }}
          >
            <img draggable={false} alt="" src={"data:image/png;base64," + shot.data} />
            {outline && (
              <span
                className="bp-highlight"
                style={{
                  left: (outline.left / outline.width) * 100 + "%",
                  top: (outline.top / outline.height) * 100 + "%",
                  width: ((outline.right - outline.left) / outline.width) * 100 + "%",
                  height: ((outline.bottom - outline.top) / outline.height) * 100 + "%",
                }}
              />
            )}
            <span
              className="bp-point"
              style={{ left: point.x * 100 + "%", top: point.y * 100 + "%" }}
            />
          </button>
          <p role="status">
            {busy
              ? "Checking selection…"
              : area
                ? corner
                  ? "Choose the opposite corner"
                  : "Choose the first corner"
                : (hover?.kind ?? "Choose an element")}
          </p>
        </>
      )}
      {tooLarge && (
        <p role="alert">
          {remaining < 0
            ? "The draft can hold eight files. Remove a comment or attachment."
            : "Inline attachments can total up to 9 MiB. Remove a comment or choose a smaller area."}
        </p>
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
        {area && corner && !choice && (
          <button
            disabled={busy}
            onClick={() => {
              setCorner(undefined);
              setError("");
            }}
          >
            Start over
          </button>
        )}
        {choice && remaining > 0 && (
          <button
            disabled={busy || outdated || (!note.trim() && !changes(choice?.style).length)}
            onClick={() => choose()}
          >
            Add another
          </button>
        )}
        {choice && (
          <button
            className="bp-add"
            disabled={
              busy ||
              outdated ||
              tooLarge ||
              comments.some((item) => !item.note.trim() && !changes(item.style).length)
            }
            onClick={() => void share()}
          >
            Add to shared draft
          </button>
        )}
      </footer>
      {guard.dialog}
    </dialog>
  );
}

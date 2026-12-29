import { useColorScheme } from "../preferences/colorScheme";
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import {
  ArrowUpRight,
  Circle,
  Diamond,
  Ellipsis,
  Eraser,
  Hand,
  Minus,
  MousePointer2,
  Pencil,
  Square,
  Type,
} from "lucide-react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  bumpVersion,
  CaptureUpdateAction,
  convertToExcalidrawElements,
  Excalidraw,
  exportToBlob,
  FONT_FAMILY,
  getSceneVersion,
  newElementWith,
  restoreElements,
} from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { plain, sameShape } from "./shapes";
import type { Elements } from "./sketches";
import "./editor.css";

export type Board = Pick<
  ExcalidrawImperativeAPI,
  "updateScene" | "getSceneElementsIncludingDeleted" | "scrollToContent"
>;
/** `changed` means the paste went in without its links, frames or attached data. */
export type Refusal = "picture" | "changed" | "unsupported";

const options = {
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: false,
    export: false,
    loadScene: false,
    saveAsImage: false,
    saveToActiveFile: false,
    toggleTheme: false,
  },
  tools: { image: false },
} as const;

// Clipboard, undo, select all, duplicate, group, layers, zoom, font size, arrows and styles.
const keys = /^(?:[acdgvxyz]|Enter|Arrow\w+|Control|Meta|Alt|AltGraph|Shift)$/i;
const codes =
  /^(?:Bracket(?:Left|Right)|Equal|Minus|Digit0|Numpad(?:0|Add|Subtract)|Comma|Period)$/;
/**
 * The editor's other shortcuts open its library, export, search, link, help and clear panels.
 * Some of those share drawings, and none can be closed behind this dialog.
 */
function allowed(event: KeyboardEvent) {
  if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    if ((event.target as Element).matches("input, textarea")) return true;
    // A shared board cannot hold the frame that F draws.
    return event.key !== "?" && (event.shiftKey || event.key.toLowerCase() !== "f");
  }
  // Option changes the typed letter on a Mac. The editor matches these two by position.
  const style = event.altKey && ["KeyC", "KeyV"].includes(event.code);
  return keys.test(event.key) || codes.test(event.code) || style;
}

/** The editor answers a pasted picture with an error that cannot be closed behind this dialog. */
function pastesPicture({ target, clipboardData }: ClipboardEvent) {
  if ((target as Element).matches("input, textarea")) return false;
  const text = clipboardData.getData("text/plain").trim();
  return !!clipboardData.files.length || (text.startsWith("<svg") && text.endsWith("</svg>"));
}

const drawingTools = [
  ["selection", "Select", MousePointer2],
  ["rectangle", "Rectangle", Square],
  ["arrow", "Arrow", ArrowUpRight],
  ["text", "Text", Type],
  ["freedraw", "Pencil", Pencil],
  ["hand", "Pan", Hand],
  ["eraser", "Eraser", Eraser],
  ["line", "Line", Minus],
  ["diamond", "Diamond", Diamond],
  ["ellipse", "Ellipse", Circle],
] as const;
type DrawingTool = (typeof drawingTools)[number][0];

/**
 * An agent sends boxes and their text before a browser can measure the font.
 * Take only the geometry from Excalidraw. The shared IDs, bindings and drawing
 * order belong to the original elements, including when two boxes look alike.
 */
function fitLabels(elements: Elements): Elements {
  // The editor assigns a seed on first load. Leave previously edited shapes alone.
  if (!elements.some((e) => e.type === "text" && e.containerId && e.seed == null)) return elements;
  const shapes = new Map(elements.map((shape) => [shape.id, shape]));
  const grown = new Map<string, Elements[number]>();
  for (const label of elements) {
    if (label.type !== "text" || !label.containerId || label.seed != null || !label.text) continue;
    const box = shapes.get(label.containerId);
    if (box?.type !== "rectangle" && box?.type !== "diamond" && box?.type !== "ellipse") continue;
    const { x, y, width, height, type } = box;
    const [container, text] = convertToExcalidrawElements([
      {
        type,
        x,
        y,
        width,
        height,
        label: {
          text: label.text,
          fontFamily: label.fontFamily,
          fontSize: label.fontSize,
        },
      },
    ]);
    if (!container || text?.type !== "text") continue;
    // Grow around the original center, keeping side connectors in place.
    const dx = (width - container.width) / 2;
    const dy = (height - container.height) / 2;
    if (dx || dy) grown.set(box.id, box);
    shapes.set(box.id, {
      ...box,
      x: x + dx,
      y: y + dy,
      width: container.width,
      height: container.height,
    });
    shapes.set(label.id, {
      ...label,
      x: text.x + dx,
      y: text.y + dy,
      width: text.width,
      height: text.height,
      text: text.text,
      lineHeight: text.lineHeight,
    });
  }
  // addMany places each endpoint just beyond the midpoint of a side. Move
  // that endpoint with its side, leaving the perpendicular coordinate alone.
  function offset(id: string, x: number, y: number) {
    const old = grown.get(id);
    if (!old) return { x: 0, y: 0 };
    const box = shapes.get(id)!;
    return {
      x: x < old.x ? box.x - old.x : x > old.x + old.width ? old.x - box.x : 0,
      y: y < old.y ? box.y - old.y : y > old.y + old.height ? old.y - box.y : 0,
    };
  }
  return elements.map((shape) => {
    if (
      shape.type !== "arrow" ||
      shape.seed != null ||
      !shape.startBinding ||
      !shape.endBinding ||
      shape.points.length !== 2
    )
      return shapes.get(shape.id)!;
    const { x, y, points } = shape;
    const last = structuredClone(points[1]!);
    const start = offset(shape.startBinding.elementId, x, y);
    const end = offset(shape.endBinding.elementId, x + last[0], y + last[1]);
    last[0] += end.x - start.x;
    last[1] += end.y - start.y;
    return {
      ...shape,
      x: x + start.x,
      y: y + start.y,
      width: Math.abs(last[0]),
      height: Math.abs(last[1]),
      points: [points[0]!, last],
    };
  });
}

/**
 * Shows another person's saved drawing in the open editor. Zoom, position and the
 * undo steps for local edits stay, and Undo never removes the other person's work.
 */
function replaceDrawing(board: Board, elements: Elements) {
  const current = new Map(board.getSceneElementsIncludingDeleted().map((e) => [e.id, e]));
  const next = restoreElements(fitLabels(elements), null).map((shape) => {
    const local = current.get(shape.id);
    current.delete(shape.id);
    if (!local) return shape;
    if (!local.isDeleted && sameShape(local, shape)) return local;
    // The editor ignores a change that does not raise the version it already has.
    return bumpVersion({ ...shape }, Math.max(local.version, shape.version));
  });
  const removed = [...current.values()].map((shape) =>
    shape.isDeleted ? shape : newElementWith(shape, { isDeleted: true }),
  );
  board.updateScene({
    elements: [...next, ...removed],
    captureUpdate: CaptureUpdateAction.NEVER,
  });
}

export function Editor({
  elements,
  incoming,
  onChange,
  onLoad,
  onReady,
  onRefuse,
  readOnly = false,
}: {
  readOnly?: boolean;
  elements: Elements;
  /** A newer drawing for the open editor. Only a new array replaces the canvas. */
  incoming?: Elements;
  onChange: (elements: Elements) => void;
  /** Reports the drawing as the editor completed it, before anyone edits it. */
  onLoad?: (elements: Elements) => void;
  onReady: (board: Board) => void;
  /** Someone dropped or pasted something the board cannot hold. */
  onRefuse: (reason: Refusal) => void;
}) {
  const theme = useColorScheme();
  const [initial] = useState(() => fitLabels(elements));
  const [active, setActive] = useState<string>("selection");
  function select(type: DrawingTool) {
    board.current?.setActiveTool({ type });
    frame.current?.querySelector<HTMLElement>(".excalidraw")?.focus();
  }
  const version = useRef<number>(undefined);
  const applying = useRef(false);
  const trimmed = useRef(false);
  const shown = useRef(incoming);
  const board = useRef<ExcalidrawImperativeAPI>(undefined);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!board.current || !incoming || shown.current === incoming) return;
    shown.current = incoming;
    applying.current = true;
    try {
      replaceDrawing(board.current, incoming);
      const current = board.current.getSceneElementsIncludingDeleted();
      version.current = getSceneVersion(current);
      onLoad?.(current.filter((shape) => !shape.isDeleted));
    } finally {
      applying.current = false;
    }
  }, [incoming, onLoad]);
  return (
    <div
      ref={frame}
      className="whiteboard-editor"
      onKeyDownCapture={(event) => {
        if (!allowed(event)) event.stopPropagation();
      }}
      onPasteCapture={(event) => {
        if (!pastesPicture(event)) return;
        event.preventDefault();
        event.stopPropagation();
        onRefuse("picture");
      }}
      onDropCapture={(event) => {
        // Files belong in the message. The editor would read them into the sketch.
        event.preventDefault();
        event.stopPropagation();
        onRefuse("picture");
      }}
    >
      {!readOnly && (
        <div className="board-tools" role="group" aria-label="Drawing tools">
          {drawingTools.slice(0, 5).map(([type, label, Icon]) => (
            <button
              type="button"
              key={type}
              aria-label={label}
              title={label}
              aria-pressed={active === type}
              onClick={() => select(type)}
            >
              <Icon />
            </button>
          ))}
          <Menu.Root>
            <Menu.Trigger
              className="board-more"
              title="More tools"
              aria-label="More tools"
              aria-pressed={drawingTools.slice(5).some(([type]) => type === active)}
            >
              <Ellipsis />
            </Menu.Trigger>
            <Menu.Content
              className="board-extras"
              sideOffset={6}
              collisionPadding={8}
              onCloseAutoFocus={(e) => e.preventDefault()}
            >
              {drawingTools.slice(5).map(([type, label, Icon]) => (
                <Menu.Item key={type} onSelect={() => select(type)}>
                  <Icon />
                  {label}
                </Menu.Item>
              ))}
            </Menu.Content>
          </Menu.Root>
        </div>
      )}
      <Excalidraw
        autoFocus
        theme={theme}
        UIOptions={options}
        validateEmbeddable={false}
        viewModeEnabled={readOnly}
        zenModeEnabled={false}
        excalidrawAPI={(ready) => {
          board.current = ready;
          onReady(ready);
        }}
        initialData={{
          elements: initial,
          appState: {
            currentItemFontFamily: FONT_FAMILY.Nunito,
            currentItemRoughness: 0,
            viewBackgroundColor: "transparent",
          },
        }}
        onPaste={(data) => {
          // Copied shapes always carry a list of files, usually an empty one.
          const image =
            Object.keys(data.files ?? {}).length > 0 ||
            data.elements?.some((item) => item.type === "image");
          // A table would open the editor's chart dialog.
          if (image || data.spreadsheet || data.errorMessage) {
            onRefuse("picture");
            return false;
          }
          if (!data.elements) return true;
          const kept = plain(data.elements);
          if (kept.length === data.elements.length && kept.every((e, i) => e === data.elements![i]))
            return true;
          if (!kept.length) {
            onRefuse("unsupported");
            return false;
          }
          data.elements = kept;
          trimmed.current = true;
          return true;
        }}
        onLinkOpen={(_, event) => event.preventDefault()}
        onChange={(next, { zoom, activeTool }) => {
          setActive(activeTool.type);
          // The editor's own label leaves out the percentage that the button shows.
          frame.current
            ?.querySelector(".reset-zoom-button")
            ?.setAttribute("aria-label", `Reset zoom, ${Math.round(zoom.value * 100)}%`);
          // This also runs while panning and selecting. The first call is the opened sketch.
          const current = getSceneVersion(next);
          const previous = version.current;
          version.current = current;
          if (applying.current) return;
          if (previous === undefined) onLoad?.(next.filter((element) => !element.isDeleted));
          // A sketch from a wide window starts zoomed out on a phone.
          if (previous === undefined && next.length)
            board.current?.scrollToContent(next, { fitToContent: true, animate: false });
          if (previous === undefined || previous === current) return;
          onChange(next.filter((element) => !element.isDeleted));
          // A change clears the last notice, so explain this paste after it lands.
          if (trimmed.current) onRefuse("changed");
          trimmed.current = false;
        }}
      />
    </div>
  );
}

/** Clears the board as one step, so Undo brings the sketch back. */
export function clearBoard(board: Board) {
  board.updateScene({ elements: [], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
}

/** Selects one shape and brings it into view. */
export function showShape(board: Board, id: string) {
  const shape = board.getSceneElementsIncludingDeleted().find((e) => e.id === id && !e.isDeleted);
  if (!shape) return;
  board.updateScene({ appState: { selectedElementIds: { [id]: true } } });
  board.scrollToContent(shape, { fitToContent: true, animate: false });
}

/** Removes what a shared board cannot hold, as one step that Undo reverses. */
export function makePlain(board: Board) {
  const current = board.getSceneElementsIncludingDeleted();
  const kept = new Map(plain(current).map((shape) => [shape.id, shape]));
  board.updateScene({
    elements: current.map((shape) => {
      const next = kept.get(shape.id);
      if (shape.isDeleted || next === shape) return shape;
      return newElementWith(
        shape,
        next ? { link: null, frameId: null, customData: undefined } : { isDeleted: true },
      );
    }),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
}

/** Draws a picture on white, whatever the theme. It carries no editable copy of the sketch. */
export async function drawSnapshot(elements: Elements) {
  const blob: Blob = await exportToBlob({
    elements: fitLabels(elements),
    files: null,
    mimeType: "image/png",
    exportPadding: 24,
    appState: {
      exportBackground: true,
      exportEmbedScene: false,
      exportWithDarkMode: false,
      viewBackgroundColor: "#ffffff",
    },
    getDimensions(width: number, height: number) {
      const scale = Math.min(2, 4096 / Math.max(width, height));
      return { width: width * scale, height: height * scale, scale };
    },
  });
  return new File([blob], "Whiteboard.png", { type: "image/png" });
}

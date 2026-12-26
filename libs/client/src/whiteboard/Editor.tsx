import {
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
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
  CaptureUpdateAction,
  Excalidraw,
  exportToBlob,
  FONT_FAMILY,
  getSceneVersion,
} from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import type { Elements } from "./sketches";
import "./editor.css";

export type Board = Pick<ExcalidrawImperativeAPI, "updateScene">;

const system = "(prefers-color-scheme: dark)";
function subscribeTheme(update: () => void) {
  const theme = new MutationObserver(update);
  theme.observe(document.documentElement, { attributes: true });
  const media = matchMedia(system);
  media.addEventListener("change", update);
  return () => {
    theme.disconnect();
    media.removeEventListener("change", update);
  };
}
function currentTheme() {
  const { colorScheme } = getComputedStyle(document.documentElement);
  const dark = colorScheme === "dark" || (colorScheme !== "light" && matchMedia(system).matches);
  return dark ? "dark" : "light";
}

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
  if (!event.ctrlKey && !event.metaKey && !event.altKey) return event.key !== "?";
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

export function Editor({
  elements,
  onChange,
  onReady,
  onRefuse,
  readOnly = false,
}: {
  readOnly?: boolean;
  elements: Elements;
  onChange: (elements: Elements) => void;
  onReady: (board: Board) => void;
  /** Someone dropped or pasted something other than shapes and text. */
  onRefuse: () => void;
}) {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme);
  const [active, setActive] = useState<string>("selection");
  function select(type: DrawingTool) {
    board.current?.setActiveTool({ type });
    frame.current?.querySelector<HTMLElement>(".excalidraw")?.focus();
  }
  const version = useRef<number>(undefined);
  const board = useRef<ExcalidrawImperativeAPI>(undefined);
  const frame = useRef<HTMLDivElement>(null);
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
        onRefuse();
      }}
      onDropCapture={(event) => {
        // Files belong in the message. The editor would read them into the sketch.
        event.preventDefault();
        event.stopPropagation();
        onRefuse();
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
          elements,
          appState: {
            currentItemFontFamily: FONT_FAMILY.Nunito,
            currentItemRoughness: 0,
            viewBackgroundColor: "transparent",
          },
        }}
        onPaste={(data) => {
          const image = data.files || data.elements?.some((item) => item.type === "image");
          // A table would open the editor's chart dialog.
          if (!image && !data.spreadsheet && !data.errorMessage) return true;
          onRefuse();
          return false;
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
          // A sketch from a wide window starts zoomed out on a phone.
          if (previous === undefined && next.length)
            board.current?.scrollToContent(next, { fitToContent: true, animate: false });
          if (previous !== undefined && previous !== current)
            onChange(next.filter((element) => !element.isDeleted));
        }}
      />
    </div>
  );
}

/** Clears the board as one step, so Undo brings the sketch back. */
export function clearBoard(board: Board) {
  board.updateScene({ elements: [], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
}

/** Draws a picture on white, whatever the theme. It carries no editable copy of the sketch. */
export async function drawSnapshot(elements: Elements) {
  const blob: Blob = await exportToBlob({
    elements,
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

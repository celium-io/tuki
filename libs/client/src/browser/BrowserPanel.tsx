import { recoverable } from "../host/recovery";
import { revealTab } from "../revealTab";
import { editorDrafts, useDiscard } from "../host/editorDrafts";
import {
  Suspense,
  useSyncExternalStore,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { BrowserShot, PromptImage } from "@tuki/protocol";
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  MousePointer2,
  Columns2,
  Check,
  ChevronDown,
  ChevronUp,
  CodeXml,
  Copy,
  Eye,
  Globe,
  LoaderCircle,
  Minus,
  Monitor,
  ZoomIn,
  MessageSquare,
  PanelRightClose,
  Plus,
  RotateCw,
  Search,
  Smartphone,
  Square,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  addressUrl,
  browserShortcut,
  macMenuKey,
  workspaceShortcut,
  type BrowserShortcut,
  type BrowserTab,
} from "../platform/browser";
import { keyLabel } from "../platform/keys";
import { WebsiteChallenge } from "./WebsiteChallenge";
import { PageDialog } from "./PageDialog";
import { PagePicker } from "./PagePicker";
import { openWebLink } from "../WebLink";
import {
  browser,
  type BrowserSession,
  type Shot,
  type Zoom,
  type BrowserView,
  type Picker,
  type Frame,
} from "./client";
import { AgentIcon } from "../agents/AgentIcon";
import { ElementReview, type AddFeedback } from "./ElementReview";
import "./browser.css";
import { localHost } from "../host/host";

const PdfPage = recoverable(() => import("./PdfPage"));
interface ToolProps {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
}

function Tool({ label, icon: Icon, onClick, disabled, pressed, ref }: ToolProps) {
  return (
    <button
      type="button"
      ref={ref}
      className="bp-tool"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={15} />
    </button>
  );
}

function TabMessage({ tab }: { tab: BrowserTab }) {
  const challenge = useSyncExternalStore(browser.onChallenge, () => browser.challenge(tab.id));
  return tab.dialog || challenge ? <MessageSquare size={14} aria-label="Website message" /> : null;
}

function NativePage({
  id,
  zoom,
  layouts,
  onError,
}: {
  id: string;
  zoom: number;
  layouts: Set<Promise<void>>;
  onError: (error: unknown) => void;
}) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = slot.current!;
    function measure() {
      const { x, y, width, height } = element.getBoundingClientRect();
      const layout = localHost.platform.browser
        .layout?.(id, width && height ? { x, y, width, height, zoom } : null)
        .catch(onError);
      if (layout) {
        layouts.add(layout);
        void layout.then(() => layouts.delete(layout));
      }
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(element.parentElement!);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [id, zoom, layouts, onError]);
  useLayoutEffect(
    () => () => {
      void localHost.platform.browser.layout?.(id, null).catch(onError);
    },
    [id, onError],
  );
  return <div className="bp-frame" ref={slot} />;
}

/** Alt 1, Ctrl 2, Meta 4, Shift 8, as CDP expects. */
function modifiers(event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}) {
  return (
    (event.altKey ? 1 : 0) |
    (event.ctrlKey ? 2 : 0) |
    (event.metaKey ? 4 : 0) |
    (event.shiftKey ? 8 : 0)
  );
}
const BUTTONS = ["left", "middle", "right"] as const;

/** Shows a tab running elsewhere as a stream of frames, and sends input back. */
function StreamPage({
  locked,
  desktopUrl,
  loading,
  id,
  zoom,
  phone,
  onError,
}: {
  locked: boolean;
  desktopUrl?: string;
  loading: boolean;
  zoom: number;
  id: string;
  phone: boolean;
  onError: (error: unknown) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef({ width: 0, height: 0 });
  const [waiting, setWaiting] = useState(true);

  // A newly mounted stream can miss its first resize while a popup is pending.
  // Later headless navigations keep their size. Resizing on every load start
  // can block the viewer behind a site that hasn't answered yet.
  const [initialLoad, setInitialLoad] = useState(loading);
  if (initialLoad && !loading) setInitialLoad(false);
  const resizeOnLoad = desktopUrl === undefined ? initialLoad : loading;

  // Electron can also defer a resize until a different address commits.
  useLayoutEffect(() => {
    const element = canvas.current!;
    if (locked) return;
    let sized = "";
    let refresh: number;
    function measure() {
      // Fit uses clientWidth. Round the split before dividing by the zoom
      // so the page gets its full CSS width at fractional panel sizes.
      const { clientWidth: width, clientHeight: height } = element;
      if (width < 1 || height < 1) return;
      const scale = window.devicePixelRatio || 1;
      const key = [width, height, scale, phone].join();
      if (key === sized) return;
      sized = key;
      window.clearTimeout(refresh);
      // Use the stream limits for both the request and the stale-frame check.
      const pageWidth = Math.min(3840, Math.round(width / zoom));
      const pageHeight = Math.min(2160, Math.round(height / zoom));
      void browser
        .request({
          type: "viewport",
          id,
          width: pageWidth,
          height: pageHeight,
          scale: scale * zoom,
          mobile: phone,
        })
        .then(() => {
          if (sized !== key || phone) return;
          // Chromium can omit the final repaint after consecutive resizes.
          // Ask once for the settled frame if the canvas still has the old size.
          refresh = window.setTimeout(() => {
            const last = viewport.current;
            if (last.width !== pageWidth || last.height !== pageHeight) browser.refreshFrame(id);
          }, 250);
        })
        .catch(onError);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => {
      sized = "";
      window.clearTimeout(refresh);
      observer.disconnect();
    };
  }, [id, phone, onError, locked, zoom, desktopUrl, resizeOnLoad]);

  // Restarting a watch requests a first frame under the screenshot lock.
  // A width change only needs the viewport command above.
  useLayoutEffect(() => {
    const element = canvas.current!;
    const context = element.getContext("2d")!;
    // Draw only the newest frame. Older ones are skipped while a decode runs.
    let latest: Frame | undefined;
    let drawing = false;
    async function draw() {
      drawing = true;
      while (latest) {
        const frame = latest;
        latest = undefined;
        const bitmap = await createImageBitmap(frame.image).catch(() => undefined);
        if (!bitmap) continue;
        viewport.current = frame.header;
        if (element.width !== bitmap.width) element.width = bitmap.width;
        if (element.height !== bitmap.height) element.height = bitmap.height;
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        setWaiting(false);
      }
      drawing = false;
    }
    const stop = browser.watch(id, (frame) => {
      if (frame.header.id !== id) return;
      latest = frame;
      if (!drawing) void draw();
    });

    function point(event: MouseEvent) {
      const rect = element.getBoundingClientRect();
      const { width, height } = viewport.current;
      if (!width || !height) return { x: 0, y: 0 };
      // The canvas letterboxes the frame with object-fit: contain.
      const scale = Math.min(rect.width / width, rect.height / height);
      const left = rect.left + (rect.width - width * scale) / 2;
      const top = rect.top + (rect.height - height * scale) / 2;
      return { x: (event.clientX - left) / scale, y: (event.clientY - top) / scale };
    }
    function mouse(event: MouseEvent, action: "down" | "up" | "move", count = 0) {
      browser.input({
        type: "mouse",
        id,
        action,
        ...point(event),
        button:
          action === "move"
            ? event.buttons & 1
              ? "left"
              : event.buttons & 2
                ? "right"
                : event.buttons & 4
                  ? "middle"
                  : "none"
            : (BUTTONS[event.button] ?? "none"),
        buttons: event.buttons,
        clickCount: count,
        modifiers: modifiers(event),
        deltaX: 0,
        deltaY: 0,
      });
    }
    let moved: MouseEvent | undefined;
    let held: MouseEvent | undefined;
    function flush() {
      if (moved) mouse(moved, "move");
      moved = undefined;
    }
    const capture = (event: PointerEvent) => element.setPointerCapture(event.pointerId);
    // Compatibility mouse events carry the platform click count. Pointer events do not.
    const onDown = (event: MouseEvent) => {
      flush();
      element.focus();
      held = event;
      mouse(event, "down", event.detail || 1);
      event.preventDefault();
    };
    const onUp = (event: MouseEvent) => {
      flush();
      held = undefined;
      mouse(event, "up", event.detail || 1);
    };
    const cancel = (event: PointerEvent) => {
      if (held)
        onUp(
          new MouseEvent("mouseup", {
            button: held.button,
            clientX: event.clientX,
            clientY: event.clientY,
          }),
        );
    };
    const onMove = (event: MouseEvent) => {
      if (!moved) requestAnimationFrame(flush);
      moved = event;
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
      browser.input({
        type: "mouse",
        id,
        action: "wheel",
        ...point(event),
        button: "none",
        buttons: event.buttons,
        clickCount: 0,
        modifiers: modifiers(event),
        deltaX: event.deltaX * unit,
        deltaY: event.deltaY * unit,
      });
    };
    const onKey = (event: KeyboardEvent) => {
      // A page streamed from another computer must not hold the Mac menu's keys.
      if (event.isComposing || macMenuKey(event)) return;
      const shortcut = browserShortcut(
        event.code,
        event.ctrlKey || event.metaKey,
        event.altKey,
        event.shiftKey,
      );
      // Panel shortcuts bubble up. Paste arrives as its own event.
      if (
        workspaceShortcut(event.code, event.ctrlKey || event.metaKey, event.altKey, event.shiftKey)
      )
        return;
      if (
        (event.ctrlKey || event.metaKey) &&
        event.code === "KeyC" &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (event.type === "keydown" && !event.repeat) {
          void browser
            .request({ type: "selection", id })
            .then((text) => {
              if (text && element.isConnected && document.activeElement === element)
                return navigator.clipboard.writeText(text);
            })
            .catch(onError);
        }
        return;
      }
      if (shortcut || ((event.ctrlKey || event.metaKey) && event.code === "KeyV")) return;
      event.preventDefault();
      event.stopPropagation();
      const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey;
      browser.input({
        type: "key",
        id,
        action: event.type === "keydown" ? "down" : "up",
        key: event.key,
        code: event.code,
        keyCode: event.keyCode,
        modifiers: modifiers(event),
        text:
          event.type === "keydown"
            ? printable
              ? event.key
              : event.key === "Enter"
                ? "\r"
                : undefined
            : undefined,
      });
    };
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text/plain");
      event.preventDefault();
      if (text) browser.input({ type: "insertText", id, text });
    };
    const onCompose = (event: CompositionEvent) => {
      if (event.data) browser.input({ type: "insertText", id, text: event.data });
    };
    const block = (event: Event) => event.preventDefault();
    const listeners: [string, EventListener][] = [
      ["pointerdown", capture as EventListener],
      ["mousedown", onDown as EventListener],
      ["mouseup", onUp as EventListener],
      ["mousemove", onMove as EventListener],
      ["pointercancel", cancel as EventListener],
      ["wheel", onWheel as EventListener],
      ["keydown", onKey as EventListener],
      ["keyup", onKey as EventListener],
      ["paste", onPaste as EventListener],
      ["compositionend", onCompose as EventListener],
      ["contextmenu", block],
    ];
    for (const [type, listener] of listeners)
      element.addEventListener(type, listener, { passive: false });
    return () => {
      moved = undefined;
      stop();
      for (const [type, listener] of listeners) element.removeEventListener(type, listener);
    };
  }, [id, onError]);

  return (
    <div className="bp-frame bp-stream">
      <canvas ref={canvas} tabIndex={0} aria-label="Page" />
      {waiting && <LoaderCircle className="bp-spin bp-stream-wait" size={20} />}
    </div>
  );
}

const zoomSteps = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

function Address({
  tab,
  navigate,
}: {
  tab?: BrowserTab;
  navigate: (url: string, done: () => void) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <form
      className="bp-address"
      onSubmit={(event) => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem("address") as HTMLInputElement;
        const url = addressUrl(input.value);
        if (!url) {
          input.setCustomValidity("Enter an HTTP or HTTPS address, for example localhost:3000.");
          input.reportValidity();
          return;
        }
        input.closest<HTMLElement>(".tuki-browser")?.focus();
        navigate(url, () => setDraft(undefined));
      }}
    >
      <input
        name="address"
        aria-label="Browser address"
        placeholder="Enter a URL or localhost port"
        spellCheck={false}
        ref={(input) => {
          if (input && tab && browser.focusNewAddress(tab.id)) input.focus();
        }}
        autoComplete="off"
        value={draft ?? tab?.url ?? ""}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          event.currentTarget.setCustomValidity("");
          setDraft(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.currentTarget.setCustomValidity("");
            setDraft(undefined);
            event.currentTarget.blur();
          }
        }}
      />
    </form>
  );
}

const useSources = editorDrafts<Map<string | null, string>>();
function Source({
  text,
  setText,
  onError,
}: {
  text: string;
  setText: (next: string) => void;
  onError: (error: unknown) => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1700);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="bp-source">
      <textarea
        aria-label="HTML source"
        value={text}
        placeholder="Paste HTML here"
        spellCheck={false}
        autoFocus
        onChange={(event) => setText(event.currentTarget.value)}
      />
      <div className="bp-source-actions">
        <Tool
          label={copied ? "Copied" : "Copy HTML"}
          icon={copied ? Check : Copy}
          disabled={!text}
          onClick={() =>
            void navigator.clipboard
              .writeText(text)
              .then(() => setCopied(true))
              .catch(onError)
          }
        />
        <button
          className="bp-render"
          disabled={!text.trim()}
          onClick={() => void browser.render(text).catch(onError)}
        >
          <Eye size={14} /> Render in new tab
        </button>
      </div>
    </div>
  );
}

function FindBar({
  tab,
  onClose,
  onError,
}: {
  tab: BrowserTab;
  onClose: () => void;
  onError: (reason: unknown) => void;
}) {
  const [text, setText] = useState("");
  const { id, matches } = tab;
  useEffect(
    () => () => {
      void browser.find(id, "").catch(onError);
    },
    [id, onError],
  );
  function next(forward: boolean) {
    if (text) void browser.find(id, text, forward).catch(onError);
  }
  return (
    <div className="bp-toolbar">
      <div className="bp-address">
        <input
          dir="auto"
          type="search"
          aria-label="Find in page"
          placeholder="Find in page"
          autoFocus
          maxLength={4096}
          value={text}
          onChange={(event) => {
            setText(event.currentTarget.value);
            void browser.find(id, event.currentTarget.value).catch(onError);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") next(!event.shiftKey);
            if (event.key === "Escape") onClose();
          }}
        />
      </div>
      {text && matches && (
        <span aria-live="polite">
          {matches.current} / {matches.count}
        </span>
      )}
      <Tool label="Previous match" icon={ChevronUp} disabled={!text} onClick={() => next(false)} />
      <Tool label="Next match" icon={ChevronDown} disabled={!text} onClick={() => next(true)} />
      <Tool label="Close search" icon={X} onClick={onClose} />
    </div>
  );
}

async function takeShot(id: string, url: string, phone: boolean): Promise<Shot> {
  const shot = await browser.comparison(id);
  const image = new Image();
  image.src = "data:image/png;base64," + shot.data;
  await image.decode();
  return { ...shot, id, url, phone, width: image.naturalWidth, height: image.naturalHeight };
}

function Comparison({
  before,
  after,
  close,
  attach,
  pending,
}: {
  before: Shot;
  after: Shot;
  close: () => void;
  attach: () => void;
  pending: boolean;
}) {
  const [showAfter, setShowAfter] = useState(false);
  return (
    <section
      className="bp-comparison"
      aria-label="Screenshot comparison"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !pending) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="bp-review-actions">
        <button autoFocus disabled={pending} onClick={close}>
          <ArrowLeft size={15} /> Back to page
        </button>
        <button className="bp-render" disabled={pending} onClick={attach}>
          {pending ? "Attaching…" : "Attach both"}
        </button>
      </div>
      <div className="bp-toggle" role="group" aria-label="Show screenshot">
        <button aria-pressed={!showAfter} onClick={() => setShowAfter(false)}>
          Before
        </button>
        <button aria-pressed={showAfter} onClick={() => setShowAfter(true)}>
          After
        </button>
      </div>
      <div className="bp-pair">
        {[before, after].map((shot, index) => {
          const label = index === 0 ? "Before" : "After";
          return (
            <figure key={label} data-selected={showAfter === (index === 1)}>
              <figcaption>{label}</figcaption>
              <img alt={label + " screenshot"} src={"data:image/png;base64," + shot.data} />
            </figure>
          );
        })}
      </div>
      <p>
        {before.width} × {before.height} px · Check the theme, data and page state before adding
        both images to the draft.
      </p>
    </section>
  );
}

export function BrowserPanel({
  project,
  session,
  reviewFile,
  onClose,
  onCapture,
  onFeedback,
  attachments = [],
}: {
  session?: BrowserSession;
  reviewFile?: { path: string; open: () => void };
  onClose: () => void;
  project?: import("./client").PreviewProject & { run: () => void };
  onCapture: (...images: PromptImage[]) => void | Promise<boolean>;
  attachments?: readonly PromptImage[];
  onFeedback?: AddFeedback;
}) {
  const [state, setState] = useState<BrowserView>();
  const [source, setSource] = useState<{ id: string | null; html: string }>();
  const [sources = new Map<string | null, string>(), writeSources, readSources] =
    useSources("tabs");
  const guard = useDiscard(false, true);
  function updateSource(id: string | null, text?: string) {
    const next = new Map(readSources());
    if (text === undefined) next.delete(id);
    else next.set(id, text);
    writeSources(next.size ? next : undefined);
  }
  const [picker, setPicker] = useState<Picker>();
  const [dismissed, setDismissed] = useState<string>();
  const [phone, setPhone] = useState(session?.phone ?? false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [zooms, setZooms] = useState(() => session?.zooms ?? new Map<string, Zoom>());
  const [fitScale, setFitScale] = useState(1);
  const [finding, setFinding] = useState(false);
  const feedbackButton = useRef<HTMLButtonElement>(null);
  const [review, setReview] = useState<{
    id: string;
    shot: BrowserShot;
    revision: string;
    add: AddFeedback;
    zoom: number;
    stale?: boolean;
  }>();
  const [capturing, setCapturing] = useState(false);
  const [before, setBefore] = useState<Shot | undefined>(session?.before);
  useLayoutEffect(() => {
    if (session) Object.assign(session, { before, phone, zooms });
  }, [session, before, phone, zooms]);
  const [after, setAfter] = useState<Shot>();
  const [captureError, setCaptureError] = useState("");
  const [working, setWorking] = useState(false);
  const generation = useRef(0);
  const compareButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null);
  const { tabs, activeId } = state ?? { tabs: [] as BrowserTab[], activeId: null };
  const tab = tabs.find((t) => t.id === activeId);
  const challenge = useSyncExternalStore(browser.onChallenge, () => browser.challenge(activeId));
  const preview = tab?.kind === "html";
  const origin = preview && tab ? browser.projectFor(tab.id) : undefined;
  const blank = !tab?.url && !preview;
  const editing = source?.id === activeId && (preview || blank);
  const pageTools =
    !blank && !editing && !tab?.error && !tab?.pdf && !challenge && !state?.awaitingNative;

  const report = useCallback((reason: unknown) => {
    setError(reason instanceof Error ? reason.message : String(reason));
  }, []);

  const baseline = before?.id === activeId ? before : undefined;
  const reviewing = !!baseline && !!after;
  const native = state?.host === "desktop" && !!localHost.platform?.browser.layout;
  const layouts = useMemo(() => new Set<Promise<void>>(), [activeId, native]);
  const locked = !native && !!tab?.desktopVisible;
  const zoomMode = activeId && !phone && !locked ? (zooms.get(activeId) ?? 1) : 1;
  const zoom = zoomMode === "fit" ? fitScale : zoomMode;
  const canZoom = tab && pageTools && !tab.dialog && !reviewing;
  function setZoom(value: Zoom) {
    if (!activeId || phone || locked) return;
    setZooms((current) => new Map(current).set(activeId, value));
  }
  const smaller = zoomSteps.findLast((step) => step < zoom - 0.001);
  const larger = zoomSteps.find((step) => step > zoom + 0.001);
  useEffect(() => {
    if (state && [...zooms.keys()].some((id) => !tabs.some((tab) => tab.id === id))) {
      setZooms(new Map([...zooms].filter(([id]) => tabs.some((tab) => tab.id === id))));
    }
  }, [zooms, tabs, state]);

  // Measure at normal size. Once a fixed width is known, dragging the
  // divider only changes the scale and needs no further page reads.
  useLayoutEffect(() => {
    if (reviewing) return;
    setFitScale(1);
    const stage = panel.current?.querySelector<HTMLElement>(".bp-stage");
    if (!stage || !activeId || !canZoom || zoomMode !== "fit" || tab.loading) return;
    let target = 0;
    let settled = false;
    let width = 0;
    let timer: number;
    let revision = 0;
    const apply = () => setFitScale(Math.min(1, Math.max(0.25, width / target)));
    const readWidth = async (current: number) => {
      // The native resize and the width query travel over different connections.
      // Measuring the old zoom can make a clipped page look fully visible.
      while (current === revision && layouts.size) await Promise.all(layouts);
      if (current === revision) return browser.request({ type: "pageWidth", id: activeId });
    };
    const measure = (current: number, remaining: number) => {
      timer = window.setTimeout(() => {
        void readWidth(current)
          .then((value) => {
            if (current !== revision) return;
            const required = Number(value);
            if (required <= target) {
              settled = target > 0;
              return;
            }
            target = required;
            apply();
            // Percentage margins grow with the fitted viewport. Check the
            // new layout, but stop on pages that keep expanding indefinitely.
            if (remaining > 0 && width / target > 0.25) measure(current, remaining - 1);
          })
          .catch((reason) => {
            if (current === revision) {
              setZooms((previous) => new Map(previous).set(activeId, 1));
              report(reason);
            }
          });
      }, 60);
    };
    const observer = new ResizeObserver(() => {
      if (!stage.clientWidth || width === stage.clientWidth) return;
      width = stage.clientWidth;
      if (target) {
        apply();
        // A fit stopped at minimum zoom can still have hidden content.
        // Resume measuring once the wider panel gives it room.
        if (settled || width / target <= 0.25) return;
      }
      window.clearTimeout(timer);
      measure(++revision, 6);
    });
    observer.observe(stage);
    return () => {
      revision++;
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [activeId, canZoom, layouts, reviewing, tab?.url, tab?.loading, zoomMode, report]);

  const transfer = tab?.blockedTransfer;
  useEffect(() => browser.onPicker(setPicker), []);
  useEffect(() => setPicker(undefined), [activeId, tab?.url, tab?.loading]);
  const comparisonLabel = working
    ? "Capturing…"
    : baseline
      ? "Compare with current"
      : "Save before";
  useLayoutEffect(() => {
    setAfter(undefined);
    setWorking(false);
    setReview((previous) => previous && { ...previous, stale: true });
    setCapturing(false);
    setCaptureError("");
    return () => {
      generation.current++;
    };
  }, [activeId, state?.host, tab?.url, tab?.loading, tab?.error, editing, phone, zoom]);

  useEffect(() => {
    if (state && before && !tabs.some((item) => item.id === before.id)) setBefore(undefined);
  }, [tabs, before, state]);

  function backToPage() {
    setAfter(undefined);
    setError("");
    requestAnimationFrame(() => compareButton.current?.focus());
  }

  async function compare({ id, url }: BrowserTab) {
    const mismatch = "Restore page, size, zoom and scroll position.";
    if (baseline && (baseline.url !== url || baseline.phone !== phone)) {
      setCaptureError(mismatch);
      return;
    }
    const current = generation.current;
    setWorking(true);
    setCaptureError("");
    setError("");
    try {
      const shot = await takeShot(id, url, phone);
      if (current !== generation.current) return;
      if (!baseline) setBefore(shot);
      else if (
        baseline.view !== shot.view ||
        baseline.width !== shot.width ||
        baseline.height !== shot.height
      )
        setCaptureError(mismatch);
      else setAfter(shot);
    } catch {
      if (current === generation.current) setCaptureError("Could not capture. Retry when ready.");
    } finally {
      if (current === generation.current) setWorking(false);
    }
  }

  async function attachBoth(first: Shot, second: Shot) {
    const images = [first, second].map(({ data }, index) => ({
      mimeType: "image/png",
      data,
      name: index ? "After.png" : "Before.png",
    }));
    const files = [...attachments, ...images];
    if (
      files.length > 8 ||
      files.reduce((sum, file) => sum + file.data.length, 0) > 12 * 1024 * 1024
    ) {
      setError(
        "Attach up to eight files totaling 9 MiB. Remove files or take smaller screenshots.",
      );
      return;
    }
    const current = generation.current;
    setWorking(true);
    setError("");
    try {
      const attached = await onCapture(...images);
      if (current !== generation.current) return;
      if (attached === false) setError("Check the draft before trying again.");
      else backToPage();
    } catch {
      if (current === generation.current) setError("Check the draft before trying again.");
    } finally {
      if (current === generation.current) setWorking(false);
    }
  }

  async function inspect(id: string) {
    if (!onFeedback) return;
    const current = generation.current;
    setCapturing(true);
    setError("");
    try {
      const { revision } = await browser.element(id, 0.5, 0.5);
      if (current !== generation.current) return;
      const shot = await browser.comparison(id);
      if (current === generation.current) setReview({ id, shot, revision, add: onFeedback, zoom });
    } catch {
      if (current === generation.current)
        setError("Could not capture the page. Try again after it loads.");
    } finally {
      if (current === generation.current) setCapturing(false);
    }
  }

  async function attachScreenshot(id: string) {
    const current = generation.current;
    setCapturing(true);
    setError("");
    try {
      const data = await browser.capture(id);
      if (current !== generation.current) return;
      await onCapture({ mimeType: "image/png", data });
    } catch {
      if (current !== generation.current) return;
      setError(
        "Could not attach the screenshot. Keep the tab visible and try again after it finishes loading.",
      );
    } finally {
      if (current === generation.current) setCapturing(false);
    }
  }

  function closeTab(id: string) {
    guard.confirm(
      () =>
        void browser
          .action("close", id)
          .then(() => updateSource(id))
          .catch(report),
      sources.has(id),
    );
  }
  function perform(action: BrowserShortcut) {
    if (review) return;
    if (action === "zoomIn" || action === "zoomOut" || action === "zoomReset") {
      if (!canZoom || locked || phone) return;
      const value = action === "zoomReset" ? 1 : action === "zoomIn" ? larger : smaller;
      if (value) setZoom(value);
    } else if (action === "find") {
      if (!pageTools) return;
      setFinding(true);
      const field = panel.current?.querySelector<HTMLInputElement>('input[type="search"]');
      field?.focus();
      field?.select();
    } else if (action === "location" && !preview) {
      const input = panel.current?.querySelector("input");
      input?.focus();
      input?.select();
    } else if (action === "new" || action === "location") {
      void browser.open().catch(report);
    } else if (action === "close") {
      if (tab) closeTab(tab.id);
      else onClose();
    } else if (tab && (action === "previous" || action === "next")) {
      const index = tabs.indexOf(tab);
      const next = tabs[(index + (action === "next" ? 1 : -1) + tabs.length) % tabs.length]!;
      browser.select(next.id);
      panel.current?.focus();
    } else if (tab && action !== "next" && action !== "previous") {
      void browser.action(action, tab.id).catch(report);
    }
  }

  const onShortcut = useEffectEvent((action: BrowserShortcut) => {
    if (review) return;
    // The key came from a native tab. Keep the next one out of the message box.
    panel.current?.focus();
    perform(action);
  });
  useEffect(() => {
    let changed = false;
    const unsubscribe = browser.onChange((next) => {
      changed = true;
      setState(next);
    });
    const removeShortcut = browser.onShortcut((action) => onShortcut(action));
    void browser
      .list()
      .then((next) => {
        if (!changed) setState(next);
      })
      .catch(report);
    return () => {
      changed = true;
      unsubscribe();
      removeShortcut();
    };
  }, [report]);

  const tabOrder = JSON.stringify(tabs.map((t) => t.id));
  useLayoutEffect(() => {
    const strip = panel.current?.querySelector<HTMLElement>(".bp-tabs");
    const current = strip?.querySelector<HTMLElement>('.bp-tab[data-active="true"]');
    if (!strip || !current) return;
    return revealTab(strip, current, ".bp-tab");
  }, [activeId, tabOrder]);

  useEffect(() => {
    setError("");
    setSource(undefined);
    setFinding(false);
  }, [activeId]);

  if (!state) return <p className="empty-hint">{error || "Opening browser…"}</p>;
  return (
    <section
      className="tuki-browser"
      tabIndex={-1}
      ref={panel}
      aria-label="Browser"
      onKeyDown={(event) => {
        const action = browserShortcut(
          event.code,
          event.ctrlKey || event.metaKey,
          event.altKey,
          event.shiftKey,
        );
        if (!action || event.nativeEvent.isComposing || macMenuKey(event)) return;
        // Also claim a held key. The Mac menu acts on any key the panel leaves.
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) perform(action);
      }}
    >
      {guard.dialog}
      <div className="bp-strip">
        {captureError && (
          <div className="bp-error bp-capture-error" data-native={native} role="alert">
            <span>{captureError}</span>
            <Tool label="Dismiss" icon={X} onClick={() => setCaptureError("")} />
          </div>
        )}
        <nav className="bp-tabs" aria-label="Browser tabs">
          {!tabs.length && <span className="bp-title">Browser</span>}
          {tabs.map((t) => {
            const matches =
              t.kind === "html"
                ? tabs.filter((other) => other.kind === "html" && other.title === t.title)
                : [];
            const label = matches.length > 1 ? `${matches.indexOf(t) + 1} · ${t.title}` : t.title;
            const Icon = t.loading ? LoaderCircle : t.kind === "html" ? CodeXml : Globe;
            return (
              <div className="bp-tab" key={t.id} data-active={t.id === activeId}>
                <button
                  className="bp-select"
                  data-agent={t.agentOwned}
                  aria-description={t.agentOwned ? "Agent tab" : undefined}
                  aria-current={t.id === activeId ? "page" : undefined}
                  title={label}
                  onClick={() => browser.select(t.id)}
                >
                  {t.agentOwned && t.id !== activeId ? (
                    <AgentIcon />
                  ) : (
                    <Icon size={14} className={t.loading ? "bp-spin" : undefined} />
                  )}
                  <span dir="auto">{label || t.url}</span>
                  {t.id !== activeId && <TabMessage tab={t} />}
                </button>
                <Tool label={`Close ${label}`} icon={X} onClick={() => closeTab(t.id)} />
              </div>
            );
          })}
        </nav>
        {tab && pageTools && !reviewing && (
          <>
            <button
              className="bp-compare"
              aria-label={comparisonLabel}
              title={comparisonLabel}
              ref={compareButton}
              disabled={tab.loading || working || capturing}
              onClick={() => void compare(tab)}
            >
              {working ? <LoaderCircle className="bp-spin" size={15} /> : <Columns2 size={15} />}
              <span>{comparisonLabel}</span>
            </button>
            {baseline && (
              <Tool
                label="Discard before"
                icon={X}
                disabled={working}
                onClick={() => {
                  setBefore(undefined);
                  setCaptureError("");
                  setError("");
                }}
              />
            )}
          </>
        )}
        <Tool
          label={"New browser tab (" + keyLabel("Ctrl+T") + ")"}
          icon={Plus}
          onClick={() => perform("new")}
        />
        <Tool label="Hide browser" icon={PanelRightClose} onClick={onClose} />
      </div>
      {!reviewing && (
        <div className="bp-toolbar">
          {!preview && (
            <>
              <Tool
                label="Go back"
                icon={ArrowLeft}
                disabled={!tab?.canGoBack}
                onClick={() => perform("back")}
              />
              <Tool
                label="Go forward"
                icon={ArrowRight}
                disabled={!tab?.canGoForward}
                onClick={() => perform("forward")}
              />
            </>
          )}
          <Tool
            label={tab?.loading ? "Stop loading" : "Reload"}
            icon={tab?.loading ? Square : RotateCw}
            disabled={blank}
            onClick={() =>
              tab && void browser.action(tab.loading ? "stop" : "reload", tab.id).catch(report)
            }
          />
          {tab?.agentOwned && (
            <span
              className="bp-agent"
              role="note"
              aria-label="The agent can read and interact with this tab."
              title="Agent tab. The agent can read and interact with this page."
            >
              <AgentIcon />
              Agent
            </span>
          )}
          {preview ? (
            <span className="bp-offline">Offline preview</span>
          ) : (
            <Address
              key={activeId}
              tab={tab}
              navigate={(url, done) => {
                guard.confirm(
                  () => {
                    void (tab ? browser.navigate(tab.id, url) : browser.open(url))
                      .then(() => {
                        if (tab) updateSource(tab.id);
                        done();
                      })
                      .catch(report);
                  },
                  !!tab && sources.has(tab.id),
                );
              }}
            />
          )}
          {(preview || blank) && (
            <Tool
              label={editing ? "Show preview" : "HTML source"}
              icon={editing ? Eye : CodeXml}
              pressed={editing}
              onClick={() => {
                if (editing) return setSource(undefined);
                if (!preview) return setSource({ id: activeId, html: "" });
                void browser
                  .source(tab.id)
                  .then((html) => setSource({ id: tab.id, html }))
                  .catch(report);
              }}
            />
          )}
          {tab && pageTools && onFeedback && !tab.dialog && (
            <Tool
              ref={feedbackButton}
              label="Comment on element"
              icon={MousePointer2}
              disabled={tab.loading || working || capturing || locked}
              onClick={() => void inspect(tab.id)}
            />
          )}
          {tab && pageTools && (
            <Tool
              label={capturing ? "Capturing screenshot" : "Attach screenshot to draft"}
              icon={capturing ? LoaderCircle : Camera}
              disabled={tab.loading || capturing || working}
              onClick={() => void attachScreenshot(tab.id)}
            />
          )}
          {pageTools && (
            <Tool
              label={"Find in page (" + keyLabel("Ctrl+F") + ")"}
              icon={Search}
              pressed={finding}
              onClick={() => setFinding(!finding)}
            />
          )}
          {canZoom && (
            <Tool
              label="Page zoom"
              icon={ZoomIn}
              disabled={locked || phone}
              pressed={zoomOpen && !locked && !phone}
              onClick={() => setZoomOpen(!zoomOpen)}
            />
          )}
          <Tool
            label={phone ? "Use full width" : "Use phone width"}
            icon={phone ? Monitor : Smartphone}
            disabled={locked || !!tab?.pdf || !!challenge}
            pressed={phone && !locked}
            onClick={() => setPhone(!phone)}
          />
        </div>
      )}
      {canZoom && zoomOpen && !locked && !phone && (
        <div className="bp-zoom" role="group" aria-label="Zoom controls">
          <Tool
            label="Zoom out"
            icon={Minus}
            disabled={!smaller}
            onClick={() => smaller && setZoom(smaller)}
          />
          <button
            className="bp-percent"
            title="Reset zoom"
            aria-label={`${Math.round(zoom * 100)}% Reset zoom`}
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <Tool
            label="Zoom in"
            icon={Plus}
            disabled={!larger}
            onClick={() => larger && setZoom(larger)}
          />
          <button
            aria-pressed={zoomMode === "fit"}
            onClick={() => setZoom(zoomMode === "fit" ? 1 : "fit")}
          >
            Fit to width
          </button>
          <Tool label="Close zoom controls" icon={X} onClick={() => setZoomOpen(false)} />
        </div>
      )}
      {!reviewing && finding && tab && pageTools && (
        <FindBar
          key={tab.id}
          tab={tab}
          onClose={() => {
            setFinding(false);
            panel.current?.focus();
          }}
          onError={report}
        />
      )}
      {error && (
        <div className="bp-error" role="alert">
          <span>{error}</span>
          <Tool label="Dismiss" icon={X} onClick={() => setError("")} />
        </div>
      )}
      {locked && (
        <div className="bp-size-note" role="status">
          Desktop controls the page size while this tab is visible there.
        </div>
      )}
      {transfer && dismissed !== transfer.id && tab && (
        <div className="bp-error" role="status">
          <span>
            {transfer.kind === "upload"
              ? native
                ? "Stop streaming this tab in other windows to upload a file here."
                : "File uploads are unavailable in streamed pages."
              : "Downloads are blocked in this panel."}
          </span>
          {tab.kind === "web" && tab.url && (
            <button
              type="button"
              className="bp-render"
              onClick={() => openWebLink(localHost, tab.url, true)}
            >
              Open in external browser
            </button>
          )}
          <Tool
            label="Dismiss"
            icon={X}
            onClick={() => {
              setDismissed(transfer.id);
              setPicker(undefined);
            }}
          />
        </div>
      )}
      {review && (
        <ElementReview
          tab={review.id}
          shot={review.shot}
          revision={review.revision}
          stale={
            !!review.stale ||
            !onFeedback ||
            tab?.id !== review.id ||
            !pageTools ||
            !!tab?.dialog ||
            locked
          }
          zoom={review.zoom}
          add={review.add}
          close={() => {
            setReview(undefined);
            requestAnimationFrame(() => (feedbackButton.current ?? panel.current)?.focus());
          }}
        />
      )}
      {preview && tab?.previewWarning && !editing && !tab.error && (
        <div className="bp-error" role="status">
          <span>{tab.previewWarning}</span>
          {project && origin?.threadId === project.threadId && origin.root === project.root && (
            <button className="bp-render" onClick={project.run}>
              Run project
            </button>
          )}
        </div>
      )}
      <div className="bp-stage" data-phone={phone && !locked}>
        {picker && picker.tab === activeId && !tab?.dialog && (
          <PagePicker
            key={picker.picker}
            event={picker}
            onClose={() => {
              setPicker((current) => (current === picker ? undefined : current));
              panel.current?.querySelector("canvas")?.focus();
            }}
            onError={report}
          />
        )}
        {challenge ? (
          <WebsiteChallenge key={challenge.challenge} request={challenge} onError={report} />
        ) : tab?.pdf && !tab.error ? (
          <Suspense fallback={<p>Opening PDF...</p>}>
            <PdfPage key={tab.pdf} id={tab.id} document={tab.pdf} />
          </Suspense>
        ) : tab?.dialog ? (
          <PageDialog key={tab.dialog.id} tab={tab} onError={report} />
        ) : baseline && after ? (
          <Comparison
            before={baseline}
            after={after}
            close={backToPage}
            pending={working}
            attach={() => void attachBoth(baseline, after)}
          />
        ) : editing ? (
          <Source
            key={activeId}
            text={sources.get(activeId) ?? source.html}
            setText={(text) => updateSource(activeId, text === source.html ? undefined : text)}
            onError={report}
          />
        ) : tab?.error ? (
          <div className="bp-empty">
            <strong>Page unavailable</strong>
            <span>{tab.error}</span>
            <button className="bp-render" onClick={() => perform("reload")}>
              Try again
            </button>
          </div>
        ) : blank ? (
          <div className="bp-empty">
            <Globe size={29} strokeWidth={1.35} />
            <strong>Open a website or a local app</strong>
            <span>Enter an address above, or preview a self-contained HTML document.</span>
            <button className="bp-render" onClick={() => setSource({ id: activeId, html: "" })}>
              <CodeXml size={15} /> Paste HTML
            </button>
            {!tabs.length && reviewFile && (
              <button className="bp-render" onClick={reviewFile.open}>
                Review {reviewFile.path} in Files
              </button>
            )}
          </div>
        ) : state.awaitingNative ? (
          <p className="bp-empty" role="status">
            Connecting to browser…
          </p>
        ) : native ? (
          <NativePage id={tab!.id} zoom={zoom} layouts={layouts} onError={report} />
        ) : (
          <StreamPage
            key={tab!.id}
            id={tab!.id}
            phone={phone && !locked}
            locked={locked}
            desktopUrl={state.host === "desktop" ? tab!.url : undefined}
            loading={tab!.loading}
            zoom={zoom}
            onError={report}
          />
        )}
      </div>
    </section>
  );
}

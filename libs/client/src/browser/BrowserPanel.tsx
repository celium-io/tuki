import { HistoryList } from "./HistoryList";
import { useNativePage } from "./useNativePage";
import { recoverable } from "../host/recovery";
import { useStreamPage } from "./useStreamPage";
import { useFitWidth } from "./useFitWidth";
import { useBrowserNavigation } from "./useBrowserNavigation";
import { useBrowserCapture } from "./useBrowserCapture";
import {
  Suspense,
  useSyncExternalStore,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PromptImage } from "@tuki/protocol";
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  MousePointer2,
  SquareDashed,
  Columns2,
  Check,
  ChevronDown,
  ChevronUp,
  CodeXml,
  Copy,
  Eye,
  Globe,
  History,
  LoaderCircle,
  Minus,
  Monitor,
  ZoomIn,
  Ellipsis,
  Plus,
  RotateCw,
  Search,
  Smartphone,
  Square,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  browserShortcut,
  macMenuKey,
  type BrowserShortcut,
  type BrowserTab,
} from "../platform/browser";
import { workspaceShortcut } from "../app/bindings";
import { keyLabel } from "../platform/keys";
import { WebsiteChallenge } from "./WebsiteChallenge";
import { PageDialog } from "./PageDialog";
import { PagePicker } from "./PagePicker";
import { openWebLink } from "../WebLink";
import { browser, type BrowserSession, type Zoom, type Picker } from "./client";
import { AgentIcon } from "../agents/AgentIcon";
import { ElementReview, type AddFeedback } from "./ElementReview";
import "./browser.css";
import { hostKey, localHost } from "../host/host";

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
  const slot = useNativePage(id, localHost.platform.browser.layout, onError, zoom, layouts);
  return <div className="bp-frame" ref={slot} />;
}

/** Shows a tab running elsewhere as a stream of frames, and sends input back. */
function StreamPage(props: Parameters<typeof useStreamPage>[0]) {
  const { canvas, waiting, menu, setMenu } = useStreamPage(props);
  const actions = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!menu || !actions.current) return;
    const node = actions.current;
    const bounds = node.getBoundingClientRect();
    node.style.left = Math.max(0, menu.x - Math.max(0, bounds.right - window.innerWidth)) + "px";
    node.style.top = Math.max(0, menu.y - Math.max(0, bounds.bottom - window.innerHeight)) + "px";
    node.querySelector("button")?.focus();
  }, [menu]);
  function close() {
    setMenu(undefined);
    canvas.current?.focus();
  }
  return (
    <div className="bp-frame bp-stream">
      <canvas ref={canvas} tabIndex={0} aria-label="Page" />
      {menu && (
        <div
          role="group"
          aria-label="Page actions"
          className="bp-context"
          ref={actions}
          style={{ left: menu.x, top: menu.y }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setMenu(undefined);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              close();
            }
          }}
        >
          {menu.link && (
            <>
              <button
                onClick={() => {
                  void navigator.clipboard.writeText(menu.link!).catch(props.onError);
                  close();
                }}
              >
                Copy link
              </button>
              <button
                onClick={() => {
                  openWebLink(localHost, menu.link!, true);
                  close();
                }}
              >
                Open link externally
              </button>
            </>
          )}
          {menu.image && (
            <button
              onClick={() => {
                openWebLink(localHost, menu.image!, true);
                close();
              }}
            >
              Open picture externally
            </button>
          )}
        </div>
      )}
      {waiting && <LoaderCircle className="bp-spin bp-stream-wait" size={20} />}
    </div>
  );
}

const zoomSteps = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

function savedZoom() {
  try {
    const zoom = Number(localStorage.getItem(hostKey(localHost, "browserZoom")));
    if (zoomSteps.includes(zoom)) return zoom;
  } catch {
    // Browsing remains available when site storage is blocked.
  }
  return 1;
}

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

export function BrowserPanel({
  pageId,
  tabKeys,
  onReviewChange,
  onSwitch,
  project,
  session,
  reviewFile,
  onClose,
  onCapture,
  onFeedback,
  attachments = [],
}: {
  pageId?: string | null;
  tabKeys?: React.Ref<React.KeyboardEventHandler>;
  onReviewChange?: (reviewing: boolean) => void;
  onSwitch?: (step: number) => void;
  session?: BrowserSession;
  reviewFile?: { path: string; open: () => void };
  onClose: () => void;
  project?: import("./client").PreviewProject & { run: () => void };
  onCapture: (...images: PromptImage[]) => void | Promise<boolean>;
  attachments?: readonly PromptImage[];
  onFeedback?: AddFeedback;
}) {
  const state = useSyncExternalStore(browser.onChange, () => browser.state);
  const [picker, setPicker] = useState<Picker>();
  const [dismissed, setDismissed] = useState<string>();
  const [phone, setPhone] = useState(session?.phone ?? false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyButton = useRef<HTMLButtonElement>(null);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [defaultZoom, setDefaultZoom] = useState(savedZoom);
  const [zooms, setZooms] = useState(() => session?.zooms ?? new Map<string, Zoom>());
  const [finding, setFinding] = useState(false);
  const areaButton = useRef<HTMLButtonElement>(null);
  const feedbackButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (session) Object.assign(session, { phone, zooms });
  }, [session, phone, zooms]);
  const [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null);
  const tabs = state?.tabs ?? [];
  const activeId = pageId === undefined ? (state?.activeId ?? null) : pageId;
  const [more, setMore] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const trigger = moreButton.current;
    if (!more || !trigger) return;
    const observer = new ResizeObserver(() => {
      if (!trigger.offsetWidth) setMore(false);
    });
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [more]);
  const tab = tabs.find((t) => t.id === activeId);
  const challenge = useSyncExternalStore(browser.onChallenge, () => browser.challenge(activeId));
  const preview = tab?.kind === "html";
  const origin = preview && tab ? browser.projectFor(tab.id) : undefined;
  const blank = !tab?.url && !preview;
  const report = useCallback((reason: unknown) => {
    setError(reason instanceof Error ? reason.message : String(reason));
  }, []);

  const navigation = useBrowserNavigation(tab, report);
  const editing = navigation.editing && (preview || blank);
  const pageTools =
    !blank && !editing && !tab?.error && !tab?.pdf && !challenge && !state?.awaitingNative;

  const native = state?.host === "desktop" && !!localHost.platform?.browser.layout;
  const layouts = useMemo(() => new Set<Promise<void>>(), [activeId, native]);
  const locked = !native && !!tab?.desktopVisible;
  const personalPage = tab?.kind === "web" && !tab.agentOwned && !tab.pdf;
  const zoomMode =
    activeId && !phone && !locked ? (zooms.get(activeId) ?? (personalPage ? defaultZoom : 1)) : 1;
  const [fitScale, setFitScale] = useState(1);
  const zoom = zoomMode === "fit" ? fitScale : zoomMode;

  const capture = useBrowserCapture({
    tab,
    state,
    session,
    phone,
    zoom,
    editing,
    attachments,
    onCapture,
    onFeedback,
    setError,
  });
  const reviewingPage = !!capture.review;
  useLayoutEffect(() => {
    if (!reviewingPage) return;
    onReviewChange?.(true);
    return () => onReviewChange?.(false);
  }, [reviewingPage, onReviewChange]);
  const restoreFocus = useRef<"area" | "element" | null>(null);
  useLayoutEffect(() => {
    if (capture.review || !restoreFocus.current) return;
    const button = restoreFocus.current === "area" ? areaButton : feedbackButton;
    restoreFocus.current = null;
    (moreButton.current?.offsetWidth
      ? moreButton.current
      : (button.current ?? panel.current)
    )?.focus();
  }, [capture.review]);
  const reviewing = !!capture.comparison;
  const canZoom = tab && pageTools && !tab.dialog && !reviewing;
  function saveZoom() {
    if (!personalPage || zoomMode === "fit") return;
    try {
      localStorage.setItem(hostKey(localHost, "browserZoom"), String(zoomMode));
    } catch {
      report(new Error("Could not save the default page zoom on this device."));
      return;
    }
    // Preserve the current scale even on background tabs without an override.
    setZooms((current) => {
      const next = new Map(current);
      for (const page of tabs) {
        if (page.kind === "web" && !page.agentOwned && !next.has(page.id))
          next.set(page.id, defaultZoom);
      }
      return next;
    });
    setDefaultZoom(zoomMode);
  }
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

  useFitWidth(panel, tab, layouts, zoomMode, !!canZoom, reviewing, setZooms, setFitScale, report);
  const transfer = tab?.blockedTransfer;
  useEffect(() => browser.onPicker(setPicker), []);
  useEffect(() => setPicker(undefined), [activeId, tab?.url, tab?.loading]);
  function perform(action: BrowserShortcut) {
    if (capture.review) return;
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
      onClose();
    } else if (action === "previous" || action === "next") {
      onSwitch?.(action === "next" ? 1 : -1);
      panel.current?.focus();
    } else if (tab) {
      void browser.action(action, tab.id).catch(report);
    }
  }

  const onShortcut = useEffectEvent((action: BrowserShortcut) => {
    if (capture.review) return;
    // The key came from a native tab. Keep the next one out of the message box.
    panel.current?.focus();
    perform(action);
  });
  useEffect(() => browser.onShortcut((action) => onShortcut(action)), []);
  useEffect(() => {
    setError("");
    setFinding(false);
    setHistoryOpen(false);
    setMore(false);
  }, [activeId]);

  function handleKey(event: React.KeyboardEvent) {
    const { code, ctrlKey, metaKey, altKey, shiftKey } = event;
    const workspace = workspaceShortcut(code, ctrlKey || metaKey, altKey, shiftKey);
    const action = browserShortcut(code, ctrlKey || metaKey, altKey, shiftKey, workspace);
    if (!action || event.nativeEvent.isComposing || macMenuKey(event)) return;
    // Also claim a held key. The Mac menu acts on any key the panel leaves.
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) perform(action);
  }
  // The selected tab is a sibling of the page, with the same keyboard commands.
  useImperativeHandle(tabKeys, () => handleKey);
  if (!state) return <p className="empty-hint">{error || "Opening browser…"}</p>;
  return (
    <section
      className="tuki-browser"
      tabIndex={-1}
      ref={panel}
      aria-label="Browser"
      onKeyDown={handleKey}
    >
      {navigation.dialog}
      {capture.captureError && (
        <div className="bp-error bp-capture-error" data-native={native} role="alert">
          <span>{capture.captureError}</span>
          <Tool label="Dismiss" icon={X} onClick={() => capture.setCaptureError("")} />
        </div>
      )}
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
          {navigation.address}
          {(preview || blank) && (
            <Tool
              label={editing ? "Show preview" : "HTML source"}
              icon={editing ? Eye : CodeXml}
              pressed={editing}
              onClick={navigation.toggleSource}
            />
          )}
          <div
            className="bp-page-tools"
            onKeyDown={(event) => {
              if (more && event.key === "Escape") {
                event.stopPropagation();
                setMore(false);
                moreButton.current?.focus();
              }
            }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setMore(false);
            }}
          >
            <button
              className="bp-tool bp-more"
              aria-label="Page tools"
              ref={moreButton}
              aria-expanded={more}
              onClick={() => setMore(!more)}
            >
              <Ellipsis size={16} />
            </button>
            <div
              className="bp-actions"
              data-open={more}
              onClick={(event) => {
                if (more && (event.target as Element).closest("button")) {
                  setMore(false);
                  moreButton.current?.focus();
                }
              }}
            >
              <Tool
                label="History"
                icon={History}
                ref={historyButton}
                pressed={historyOpen}
                onClick={() => setHistoryOpen(!historyOpen)}
              />
              {tab && pageTools && onFeedback && !tab.dialog && (
                <>
                  <Tool
                    ref={feedbackButton}
                    label="Comment on element"
                    icon={MousePointer2}
                    disabled={tab.loading || capture.working || capture.capturing || locked}
                    onClick={() => void capture.inspect(tab.id)}
                  />
                  <Tool
                    ref={areaButton}
                    label="Mark area"
                    icon={SquareDashed}
                    disabled={tab.loading || capture.working || capture.capturing || locked}
                    onClick={() => void capture.inspect(tab.id, true)}
                  />
                </>
              )}
              {tab && pageTools && (
                <Tool
                  label={capture.capturing ? "Capturing screenshot" : "Attach screenshot to draft"}
                  icon={capture.capturing ? LoaderCircle : Camera}
                  disabled={tab.loading || capture.capturing || capture.working}
                  onClick={() => void capture.attachScreenshot(tab.id)}
                />
              )}
              {pageTools && (
                <Tool
                  label={
                    "Find in page" +
                    (browserShortcut(
                      "KeyF",
                      true,
                      false,
                      false,
                      workspaceShortcut("KeyF", true, false, false),
                    )
                      ? " (" + keyLabel("Ctrl+F") + ")"
                      : "")
                  }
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
              {tab && pageTools && !reviewing && (
                <>
                  <button
                    className="bp-compare"
                    aria-label={capture.comparisonLabel}
                    title={capture.comparisonLabel}
                    ref={capture.compareButton}
                    disabled={tab.loading || capture.working || capture.capturing}
                    onClick={() => void capture.compare(tab)}
                  >
                    {capture.working ? (
                      <LoaderCircle className="bp-spin" size={15} />
                    ) : (
                      <Columns2 size={15} />
                    )}
                    <span>{capture.comparisonLabel}</span>
                  </button>
                  {capture.baseline && (
                    <Tool
                      label="Discard before"
                      icon={X}
                      disabled={capture.working}
                      onClick={capture.discardBefore}
                    />
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {historyOpen && !reviewing && (
        <HistoryList
          dismiss={() => {
            setHistoryOpen(false);
            historyButton.current?.focus();
          }}
        />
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
          {personalPage && (
            <button
              disabled={zoomMode === "fit" || zoomMode === defaultZoom}
              onClick={saveZoom}
              title={`Default for new pages: ${Math.round(defaultZoom * 100)}%`}
            >
              {zoomMode === defaultZoom ? "Default" : "Make default"}
            </button>
          )}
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
      {capture.review && (
        <ElementReview
          tab={capture.review.id}
          shot={capture.review.shot}
          area={capture.review.area}
          surface={capture.review.surface}
          attachments={attachments}
          revision={capture.review.revision}
          stale={
            !!capture.review.stale ||
            !onFeedback ||
            tab?.id !== capture.review.id ||
            !pageTools ||
            !!tab?.dialog ||
            locked
          }
          zoom={capture.review.zoom}
          add={capture.review.add}
          close={() => {
            restoreFocus.current = capture.review?.area ? "area" : "element";
            capture.setReview(undefined);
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
        ) : capture.comparison ? (
          capture.comparison
        ) : editing ? (
          <Source
            key={activeId}
            text={navigation.text}
            setText={navigation.edit}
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
            <button className="bp-render" onClick={navigation.toggleSource}>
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

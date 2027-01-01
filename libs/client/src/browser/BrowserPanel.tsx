import { recoverable } from "../host/recovery";
import { revealTab } from "../revealTab";
import { middleClickClose } from "../middleClickClose";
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
  browserShortcut,
  macMenuKey,
  type BrowserShortcut,
  type BrowserTab,
} from "../platform/browser";
import { useBindings, workspaceShortcut } from "../app/bindings";
import { keyLabel } from "../platform/keys";
import { WebsiteChallenge } from "./WebsiteChallenge";
import { PageDialog } from "./PageDialog";
import { PagePicker } from "./PagePicker";
import { openWebLink } from "../WebLink";
import { browser, type BrowserSession, type Zoom, type Picker } from "./client";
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

/** Shows a tab running elsewhere as a stream of frames, and sends input back. */
function StreamPage(props: Parameters<typeof useStreamPage>[0]) {
  const { canvas, waiting } = useStreamPage(props);
  return (
    <div className="bp-frame bp-stream">
      <canvas ref={canvas} tabIndex={0} aria-label="Page" />
      {waiting && <LoaderCircle className="bp-spin bp-stream-wait" size={20} />}
    </div>
  );
}

const zoomSteps = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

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
  const state = useSyncExternalStore(browser.onChange, () => browser.state);
  const [picker, setPicker] = useState<Picker>();
  const [dismissed, setDismissed] = useState<string>();
  const [phone, setPhone] = useState(session?.phone ?? false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [zooms, setZooms] = useState(() => session?.zooms ?? new Map<string, Zoom>());
  const [finding, setFinding] = useState(false);
  const areaButton = useRef<HTMLButtonElement>(null);
  const feedbackButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (session) Object.assign(session, { phone, zooms });
  }, [session, phone, zooms]);
  const [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null);
  const { tabs, activeId } = state ?? { tabs: [] as BrowserTab[], activeId: null };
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
  const zoomMode = activeId && !phone && !locked ? (zooms.get(activeId) ?? 1) : 1;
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
  const restoreFocus = useRef<"area" | "element" | null>(null);
  useLayoutEffect(() => {
    if (capture.review || !restoreFocus.current) return;
    const button = restoreFocus.current === "area" ? areaButton : feedbackButton;
    restoreFocus.current = null;
    (button.current ?? panel.current)?.focus();
  }, [capture.review]);
  const reviewing = !!capture.comparison;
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
      if (tab) navigation.closeTab(tab.id);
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
    if (capture.review) return;
    // The key came from a native tab. Keep the next one out of the message box.
    panel.current?.focus();
    perform(action);
  });
  useEffect(() => browser.onShortcut((action) => onShortcut(action)), []);
  const bindings = useBindings();
  const tabOrder = JSON.stringify(tabs.map((t) => t.id));
  useLayoutEffect(() => {
    const strip = panel.current?.querySelector<HTMLElement>(".bp-tabs");
    const current = strip?.querySelector<HTMLElement>('.bp-tab[data-active="true"]');
    if (!strip || !current) return;
    return revealTab(strip, current, ".bp-tab");
  }, [activeId, tabOrder]);

  useEffect(() => {
    setError("");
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
        const { code, ctrlKey, metaKey, altKey, shiftKey } = event;
        const workspace = workspaceShortcut(code, ctrlKey || metaKey, altKey, shiftKey);
        const action = browserShortcut(code, ctrlKey || metaKey, altKey, shiftKey, workspace);
        if (!action || event.nativeEvent.isComposing || macMenuKey(event)) return;
        // Also claim a held key. The Mac menu acts on any key the panel leaves.
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) perform(action);
      }}
    >
      {navigation.dialog}
      <div className="bp-strip">
        {capture.captureError && (
          <div className="bp-error bp-capture-error" data-native={native} role="alert">
            <span>{capture.captureError}</span>
            <Tool label="Dismiss" icon={X} onClick={() => capture.setCaptureError("")} />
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
              <div
                className="bp-tab"
                key={t.id}
                data-active={t.id === activeId}
                {...middleClickClose(() => navigation.closeTab(t.id))}
              >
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
                <Tool label={`Close ${label}`} icon={X} onClick={() => navigation.closeTab(t.id)} />
              </div>
            );
          })}
        </nav>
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
        <Tool
          label={"New browser tab" + (bindings.tab ? " (" + keyLabel(bindings.tab) + ")" : "")}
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
          {navigation.address}
          {(preview || blank) && (
            <Tool
              label={editing ? "Show preview" : "HTML source"}
              icon={editing ? Eye : CodeXml}
              pressed={editing}
              onClick={navigation.toggleSource}
            />
          )}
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

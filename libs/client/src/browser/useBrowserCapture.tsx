import { useMemo, useState, useRef, useLayoutEffect } from "react";
import { Media } from "../media/Media";
import { ArrowLeft } from "lucide-react";
import type { BrowserShot, PromptImage } from "@tuki/protocol";
import type { BrowserTab } from "../platform/browser";
import type { AddFeedback } from "./ElementReview";
import { browser, type Shot, type BrowserView, type BrowserSession } from "./client";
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
  const shots = useMemo(
    () =>
      [before, after].map((shot, index) => ({
        mimeType: "image/png",
        data: shot.data,
        name: (index ? "After" : "Before") + " screenshot",
      })),
    [before, after],
  );
  const [showAfter, setShowAfter] = useState(false);
  return (
    <section
      className="bp-comparison"
      aria-label="Screenshot comparison"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !pending) {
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
        {shots.map((shot, index, group) => {
          const label = index === 0 ? "Before" : "After";
          return (
            <figure key={label} data-selected={showAfter === (index === 1)}>
              <figcaption>{label}</figcaption>
              <Media file={shot} group={group} alt={label + " screenshot"} />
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

export function useBrowserCapture({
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
}: {
  tab?: BrowserTab;
  state?: BrowserView;
  session?: BrowserSession;
  phone: boolean;
  zoom: number;
  editing: boolean;
  attachments: readonly PromptImage[];
  onCapture: (...images: PromptImage[]) => void | Promise<boolean>;
  onFeedback?: AddFeedback;
  setError: (error: string) => void;
}) {
  const activeId = state?.activeId;
  const [review, setReview] = useState<{
    id: string;
    shot: BrowserShot;
    revision: string;
    add: AddFeedback;
    zoom: number;
    stale?: boolean;
  }>();
  const [pending, setPending] = useState<"capture" | "comparison">();
  const capturing = pending === "capture";
  const working = pending === "comparison";
  const [before, setBefore] = useState<Shot | undefined>(session?.before);
  const [after, setAfter] = useState<Shot>();
  const [captureError, setCaptureError] = useState("");

  const generation = useRef(0);
  const compareButton = useRef<HTMLButtonElement>(null);
  const baseline = before?.id === activeId ? before : undefined;

  const comparisonLabel = working
    ? "Capturing…"
    : baseline
      ? "Compare with current"
      : "Save before";
  useLayoutEffect(() => {
    setAfter(undefined);
    setPending(undefined);
    setReview((previous) => previous && { ...previous, stale: true });
    setCaptureError("");
    return () => {
      generation.current++;
    };
  }, [activeId, state?.host, tab?.url, tab?.loading, tab?.error, editing, phone, zoom]);

  useLayoutEffect(() => {
    if (state && before && !state.tabs.some((item) => item.id === before.id)) {
      setBefore(undefined);
      return;
    }
    if (session) session.before = before;
  }, [state, before, session]);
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
    setPending("comparison");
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
      if (current === generation.current) setPending(undefined);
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
    setPending("comparison");
    setError("");
    try {
      const attached = await onCapture(...images);
      if (current !== generation.current) return;
      if (attached === false) setError("Check the draft before trying again.");
      else backToPage();
    } catch {
      if (current === generation.current) setError("Check the draft before trying again.");
    } finally {
      if (current === generation.current) setPending(undefined);
    }
  }

  async function inspect(id: string) {
    if (!onFeedback) return;
    const current = generation.current;
    setPending("capture");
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
      if (current === generation.current) setPending(undefined);
    }
  }

  async function attachScreenshot(id: string) {
    const current = generation.current;
    setPending("capture");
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
      if (current === generation.current) setPending(undefined);
    }
  }

  const comparison =
    baseline && after ? (
      <Comparison
        before={baseline}
        after={after}
        close={backToPage}
        pending={working}
        attach={() => void attachBoth(baseline, after)}
      />
    ) : null;
  return {
    review,
    setReview,
    working,
    capturing,
    baseline,
    comparisonLabel,
    compareButton,
    compare,
    comparison,
    captureError,
    setCaptureError,
    inspect,
    attachScreenshot,
    discardBefore: () => {
      setBefore(undefined);
      setCaptureError("");
      setError("");
    },
  };
}

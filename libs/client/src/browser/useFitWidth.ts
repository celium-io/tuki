import { useLayoutEffect } from "react";
import type { BrowserTab } from "../platform/browser";
import { browser, type Zoom } from "./client";

export function useFitWidth(
  panel: React.RefObject<HTMLElement | null>,
  tab: BrowserTab | undefined,
  layouts: Set<Promise<void>>,
  zoomMode: Zoom,
  canZoom: boolean,
  reviewing: boolean,
  setZooms: React.Dispatch<React.SetStateAction<Map<string, Zoom>>>,
  setFitScale: (value: number) => void,
  report: (error: unknown) => void,
) {
  const activeId = tab?.id;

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
  }, [
    activeId,
    canZoom,
    layouts,
    reviewing,
    tab?.url,
    tab?.loading,
    zoomMode,
    report,
    panel,
    setZooms,
    setFitScale,
  ]);
}

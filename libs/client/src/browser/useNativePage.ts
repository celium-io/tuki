import { useLayoutEffect, useRef } from "react";
import type { BrowserBounds } from "../platform/browser";

type Layout = (id: string, bounds: BrowserBounds | null) => Promise<void>;

// Remeasure on zoom without hiding the current view. Fit waits for pending
// Electron layouts before asking Chromium to measure the page.
export function useNativePage(
  id: string,
  layout: Layout | undefined,
  onError: (error: unknown) => void,
  zoom = 1,
  layouts?: Set<Promise<void>>,
) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!layout) return;
    const element = slot.current!;
    const measure = () => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const pending = layout(id, width && height ? { x, y, width, height, zoom } : null).catch(
        onError,
      );
      if (layouts) {
        layouts.add(pending);
        void pending.then(() => layouts.delete(pending));
      }
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(element.parentElement!);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [id, layout, zoom, layouts, onError]);
  useLayoutEffect(
    () => () => {
      void layout?.(id, null).catch(onError);
    },
    [id, layout, onError],
  );
  return slot;
}

import { CheckCircle } from "lucide-react";
import { useRef, type PointerEvent, type ReactNode } from "react";

// Let the browser own vertical scrolling and back gestures at the screen edge.
// Only the moving row is touched during the drag, never the React thread list.
export function SwipeSettle({ children, settle }: { children: ReactNode; settle?: () => void }) {
  const drag = useRef<{ id: number; x: number; y: number; threshold: number } | null>(null);
  const moved = useRef(false);
  function finish(e: PointerEvent<HTMLDivElement>, release = false) {
    const start = drag.current;
    if (!start || start.id !== e.pointerId) return;
    drag.current = null;
    const row = e.currentTarget;
    const commit = release && moved.current && e.clientX - start.x >= start.threshold;
    delete row.dataset.dragging;
    delete row.dataset.ready;
    row.style.removeProperty("--swipe");
    if (commit) settle?.();
  }
  return (
    <div
      className="swipe-settle"
      onPointerDown={(e) => {
        moved.current = false;
        if (!settle || e.pointerType !== "touch" || !e.isPrimary || e.clientX < 24) return;
        drag.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          threshold: Math.min(108, Math.max(76, e.currentTarget.clientWidth * 0.28)),
        };
      }}
      onPointerMove={(e) => {
        const start = drag.current;
        if (!start || start.id !== e.pointerId) return;
        const dx = e.clientX - start.x,
          dy = Math.abs(e.clientY - start.y);
        const row = e.currentTarget;
        if (!moved.current) {
          if (Math.max(Math.abs(dx), dy) < 9) return;
          if (dx < dy * 1.4 || dx <= 0) {
            drag.current = null;
            return;
          }
          row.setPointerCapture(e.pointerId);
          moved.current = true;
          row.dataset.dragging = "";
        }
        row.dataset.ready = String(dx >= start.threshold);
        row.style.setProperty("--swipe", Math.max(0, Math.min(dx, start.threshold + 24)) + "px");
      }}
      onPointerUp={(e) => finish(e, true)}
      onPointerCancel={(e) => finish(e)}
      onLostPointerCapture={(e) => {
        if (e.target === e.currentTarget) finish(e);
      }}
      onClickCapture={(e) => {
        if (moved.current && e.detail) {
          e.stopPropagation();
          e.preventDefault();
        }
        moved.current = false;
      }}
    >
      <div className="swipe-label" aria-hidden="true">
        <CheckCircle />
        Settle
      </div>
      {children}
    </div>
  );
}

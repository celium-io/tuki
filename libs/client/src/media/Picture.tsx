import { useLayoutEffect, useRef, useState } from "react";
import { Minus, Plus, Maximize } from "lucide-react";

type Point = { x: number; y: number };

function gesture(points: Map<number, Point>) {
  const [a, b] = points.values();
  if (!a) return;
  if (!b) return { ...a, span: 0 };
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(a.x - b.x, a.y - b.y) };
}

export function Picture({ src, name }: { src: string; name: string }) {
  const pane = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const fit = useRef(1);
  const scale = useRef(0);
  const [percent, setPercent] = useState(0);
  const [failed, setFailed] = useState(false);

  // Resize the scrollable surface around the same image pixel, including while
  // the midpoint between two fingers is moving.
  function zoom(value: number, from?: Point, to = from) {
    const box = pane.current,
      img = image.current;
    if (!box || !img?.naturalWidth) return;
    const bounds = box.getBoundingClientRect();
    const before = img.getBoundingClientRect();
    const center = { x: bounds.left + box.clientWidth / 2, y: bounds.top + box.clientHeight / 2 };
    const origin = from ?? center;
    const target = to ?? center;
    const next = Math.max(fit.current, Math.min(8, value));
    const ratio = next / (scale.current || next);
    img.style.width = img.naturalWidth * next + "px";
    img.style.height = img.naturalHeight * next + "px";
    box.scrollLeft = (origin.x - before.left) * ratio - (target.x - bounds.left);
    box.scrollTop = (origin.y - before.top) * ratio - (target.y - bounds.top);
    scale.current = next;
    setPercent(Math.round(next * 100));
  }
  useLayoutEffect(() => {
    const box = pane.current!,
      img = image.current!;
    function measure() {
      if (!img.naturalWidth || !box.clientWidth || !box.clientHeight) return;
      const fitting = !scale.current || scale.current === fit.current;
      fit.current = Math.min(
        1,
        box.clientWidth / img.naturalWidth,
        box.clientHeight / img.naturalHeight,
      );
      zoom(fitting ? fit.current : scale.current);
    }
    function wheel(event: WheelEvent) {
      event.preventDefault();
      zoom(scale.current * (event.deltaY < 0 ? 1.2 : 1 / 1.2), {
        x: event.clientX,
        y: event.clientY,
      });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    img.addEventListener("load", measure);
    box.addEventListener("wheel", wheel, { passive: false });
    measure();
    return () => {
      observer.disconnect();
      img.removeEventListener("load", measure);
      box.removeEventListener("wheel", wheel);
    };
  }, []);
  return (
    <>
      <div
        className="media-pane"
        ref={pane}
        tabIndex={0}
        role="region"
        aria-label="Picture"
        onDoubleClick={(e) =>
          zoom(scale.current === fit.current ? Math.max(1, fit.current * 2) : fit.current, {
            x: e.clientX,
            y: e.clientY,
          })
        }
        onPointerDown={(e) => {
          if (e.button !== 0 || pointers.current.size >= 2) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }}
        onLostPointerCapture={(e) => pointers.current.delete(e.pointerId)}
        onPointerMove={(e) => {
          const points = pointers.current;
          if (!points.has(e.pointerId)) return;
          const before = gesture(points)!;
          points.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const after = gesture(points)!;
          zoom(scale.current * (before.span ? after.span / before.span : 1), before, after);
        }}
      >
        <img draggable={false} alt={name} src={src} ref={image} onError={() => setFailed(true)} />
        {failed && <p role="alert">Could not display this picture.</p>}
      </div>
      <div className="media-bar" role="group" aria-label="Zoom">
        <button aria-label="Zoom out" onClick={() => zoom(scale.current / 1.4)}>
          <Minus />
        </button>
        <button
          aria-label={"Actual size, current zoom " + percent + "%"}
          title="Actual size"
          onClick={() => zoom(1)}
        >
          {percent}%
        </button>
        <button aria-label="Zoom in" onClick={() => zoom(scale.current * 1.4)}>
          <Plus />
        </button>
        <button onClick={() => zoom(fit.current)}>
          <Maximize />
          Fit
        </button>
      </div>
    </>
  );
}

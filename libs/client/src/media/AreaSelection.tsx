import { useState, type PointerEvent } from "react";

type Point = { x: number; y: number };
function point(event: PointerEvent<HTMLDivElement>) {
  const box = event.currentTarget.getBoundingClientRect();
  const percent = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 10;
  return {
    x: percent((event.clientX - box.left) / box.width),
    y: percent((event.clientY - box.top) / box.height),
  };
}

export function AreaSelection({
  label,
  choose,
}: {
  label: string;
  choose: (selection: string) => void;
}) {
  const [area, setArea] = useState<{ start: Point; end: Point }>();
  return (
    <div
      className="select-area"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const start = point(event);
        setArea({ start, end: start });
      }}
      onPointerMove={(event) => {
        if (area && event.isPrimary) setArea({ ...area, end: point(event) });
      }}
      onPointerCancel={() => setArea(undefined)}
      onPointerUp={(event) => {
        if (!area || !event.isPrimary) return;
        const { start } = area,
          end = point(event);
        const show = ({ x, y }: Point) => "(" + x + "%, " + y + "%)";
        choose(label + " · " + show(start) + " to " + show(end));
        setArea(undefined);
      }}
    >
      {area && (
        <span
          style={{
            left: Math.min(area.start.x, area.end.x) + "%",
            top: Math.min(area.start.y, area.end.y) + "%",
            width: Math.abs(area.start.x - area.end.x) + "%",
            height: Math.abs(area.start.y - area.end.y) + "%",
          }}
        />
      )}
    </div>
  );
}

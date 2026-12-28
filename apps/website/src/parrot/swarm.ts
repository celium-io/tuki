import { visible, type Bird, type Pixel } from "./bird.ts";

// The canvas reaches past the bird on every side so no pixel leaves it mid-flight.
export const field = { x: -36, y: -46, width: 72, height: 66 };

type Speck = {
  from: Pixel;
  to: Pixel;
  angle: number;
  radius: number;
  turn: number;
  delay: number;
};

/** Pair the pixels of two birds from the top down. The larger bird sets the count. */
export function swarm(from: Bird, to: Bird): Speck[] {
  const down = (a: Pixel, b: Pixel) => a[1] - b[1] || a[0] - b[0];
  const a = visible(from).sort(down);
  const b = visible(to).sort(down);
  const count = Math.max(a.length, b.length);
  return Array.from({ length: count }, (_, i) => {
    const start = a[Math.floor((i * a.length) / count)]!;
    return {
      from: start,
      to: b[Math.floor((i * b.length) / count)]!,
      angle: Math.atan2(start[1] + 9, start[0]) + (Math.random() - 0.5) * 1.3,
      radius: 8 + Math.random() * 13,
      turn: 1.2 + Math.random() * 1.1,
      delay: Math.random() * 0.2,
    };
  });
}

/** Draw the swarm at a time from 0, the old bird, to 1, the new one. */
export function draw(canvas: CanvasRenderingContext2D, specks: Speck[], time: number) {
  canvas.clearRect(0, 0, field.width, field.height);
  for (const { from, to, angle, radius, turn, delay } of specks) {
    const t = Math.min(1, Math.max(0, (time - delay) / 0.8));
    const travel = t * t * (3 - 2 * t);
    const lift = Math.sin(Math.PI * t ** 0.8);
    const heading = angle + turn * travel;
    const x = from[0] + (to[0] - from[0]) * travel + Math.cos(heading) * radius * lift;
    const y = from[1] + (to[1] - from[1]) * travel + (Math.sin(heading) * radius * 0.7 - 7) * lift;
    canvas.fillStyle = t < 0.5 ? from[2] : to[2];
    canvas.fillRect(Math.round(x) - field.x, Math.round(y) - field.y, 1, 1);
  }
}

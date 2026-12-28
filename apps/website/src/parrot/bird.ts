import { parrot, pixelPath, type Layer } from "@tuki/client/parrot";

export type Bird = ReturnType<typeof parrot>;
export type Pixel = readonly [x: number, y: number, color: string];

const paths = (layers: Layer[]) =>
  layers.map(({ color, pixels }) => `<path fill="${color}" d="${pixelPath(pixels)}"/>`).join("");

/** The contents of the bird's SVG. The page build and the browser both draw with it. */
export function markup(bird: Bird) {
  const face = `${paths(bird.head)}${paths(bird.top)}${paths(bird.beak)}`;
  const eyes = `<g class="eye">${paths(bird.eye)}</g><g class="lid">${paths(bird.lid)}</g>`;
  const head = `<g class="head"${bird.sleepy ? " data-sleepy" : ""}>${face}${eyes}</g>`;
  return `${paths(bird.tail)}${paths(bird.body)}${head}${paths(bird.wing)}${paths(bird.feet)}`;
}

/** Only the pixels left showing once every layer is down. */
export function visible(bird: Bird): Pixel[] {
  const shown = new Map<string, Pixel>();
  const eye = bird.sleepy ? bird.lid : bird.eye;
  for (const part of [
    bird.tail,
    bird.body,
    bird.head,
    bird.top,
    bird.beak,
    eye,
    bird.wing,
    bird.feet,
  ])
    for (const { color, pixels } of part)
      for (const [x, y] of pixels) shown.set(x + "," + y, [x, y, color]);
  return [...shown.values()];
}

/** A new bird with different colors from the one it replaces. */
export function hatch(previous: Bird) {
  const colors = (bird: Bird) =>
    JSON.stringify([bird.head, bird.body].map((part) => part.map((l) => l.color)));
  let next: Bird;
  do next = parrot(Math.random().toString(36).slice(2));
  while (colors(next) === colors(previous));
  return next;
}

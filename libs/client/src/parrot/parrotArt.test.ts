import assert from "node:assert/strict";
import { test } from "node:test";
import { parrotScene } from "./parrotArt.ts";
import { grass, grassWidth } from "./grass.ts";
import { pixelPath, type Layer } from "./parrotPixels.ts";

const scenes = Array.from({ length: 400 }, (_, i) => parrotScene(String(i + 1).padStart(3, "0")));
const pixels = (layers: Layer[]) => layers.flatMap((l) => l.pixels);
const key = (x: number, y: number) => x + "," + y;

test("the grass repeats per thread and fills the prompt edge without wrapping rows", () => {
  const strips = new Set<string>();
  for (let i = 0; i < 16; i++) {
    const layers = grass(String(i));
    assert.deepEqual(layers, grass(String(i)));
    strips.add(JSON.stringify(layers));
    const base = new Set<number>();
    for (const { color, pixels } of layers) {
      assert.match(color, /^#[0-9a-f]{6}$/);
      for (const [x, y] of pixels) {
        assert.ok(x >= 0 && x < grassWidth && y >= 0 && y < 12);
        if (y === 11) base.add(x);
      }
    }
    assert.equal(base.size, grassWidth);
  }
  assert.equal(strips.size, 16);
});

test("the bird itself varies by thread and repeats without relying on the perch or timing", () => {
  const birds = new Set<string>();
  for (let i = 0; i < 100; i++) {
    const scene = scenes[i]!;
    assert.deepEqual(scene, parrotScene(String(i + 1).padStart(3, "0")));
    const b = scene.bird;
    // Compare the visible pixels after layering, without hidden eye frames.
    const painted = new Map<string, string>();
    for (const layer of [
      ...b.tail,
      ...b.body,
      ...b.head,
      ...b.top,
      ...b.beak,
      ...(b.sleepy ? b.lid : b.eye),
      ...b.wing,
      ...b.feet,
    ]) {
      for (const [x, y] of layer.pixels) painted.set(key(x, y), layer.color);
    }
    birds.add(JSON.stringify([...painted].sort()));
  }
  assert.equal(birds.size, 100);
  const plumages = scenes.map(
    ({ bird }) =>
      bird.head.find((layer) => layer.pixels.some(([x, y]) => x === 3 && y === -19))!.color,
  );
  assert.equal(new Set(plumages).size, 15);
});

test("the branch grows from the left and sprouts extra leaves independently of its length", () => {
  const foliage = new Map<number, Set<string>>();
  for (const { branch } of scenes) {
    const wood = pixels(branch.bark).map(([x]) => x);
    const tip = Math.max(...wood);
    assert.equal(Math.min(...wood), -59);
    assert.ok(tip < 59);
    const leaves = pixels(branch.leaves);
    assert.ok(
      leaves.some(([x]) => x > tip),
      "leaves at the right tip",
    );
    assert.ok(
      leaves.some(([x]) => x < tip - 10),
      "a separate sprig",
    );
    const variants = foliage.get(tip) ?? new Set<string>();
    variants.add(JSON.stringify(branch.leaves));
    foliage.set(tip, variants);
  }
  assert.equal(foliage.size, 8);
  for (const variants of foliage.values()) assert.ok(variants.size > 1);
});

test("v1 seeds retain the lovebird and the four accessories", () => {
  const bird = parrotScene("005").bird;
  assert.ok(bird.head.some((layer) => layer.color === "#ff7296"));
  assert.ok(bird.body.some((layer) => layer.color === "#c0ef57"));
  assert.deepEqual(bird.top, []);
  for (const [id, x, y, color] of [
    ["003", -2, -24, "#f7c34c"], // crown
    ["009", 0, -23, "#f45082"], // bow
    ["014", -2, -24, "#c7ff55"], // sprout
    ["015", 2, -22, "#f45082"], // flower
  ] as const) {
    assert.ok(
      parrotScene(id).bird.top.some(
        (l) => l.color === color && l.pixels.some(([a, b]) => a === x && b === y),
      ),
      id,
    );
  }
});

test("each perch supports both feet on the level part of the branch", () => {
  assert.deepEqual(
    new Set(scenes.map((s) => s.perch)),
    new Set(Array.from({ length: 45 }, (_, i) => i - 20)),
  );
  for (const { bird, branch, perch } of scenes) {
    const bark = new Set(
      pixels(branch.bark.filter((l) => l.color !== "#281c36")).map(([x, y]) => key(x, y)),
    );
    const toes = pixels(bird.feet.filter((l) => l.color === "#ffb462")).filter(([, y]) => y === 0);
    assert.deepEqual(toes, [
      [-4, 0],
      [-2, 0],
      [1, 0],
      [3, 0],
    ]);
    for (const [x] of toes) {
      const foot = perch - x - 1;
      assert.ok(bark.has(key(foot, 0)) && bark.has(key(foot, 1)));
    }
    const eye = pixels(bird.eye);
    assert.ok(eye.length > 0 && bird.beak.length > 0 && bird.lid.length > 0);
    const head = new Set(pixels(bird.head).map(([x, y]) => key(x, y)));
    for (const [x, y] of [...eye, ...pixels(bird.lid)]) assert.ok(head.has(key(x, y)));
  }
});

test("the entire animation fits the viewBox and stays clear of the leaves", () => {
  for (const { bird: b, perch, branch, blink, bob } of scenes) {
    const occupied = new Set<string>();
    function check(layers: Layer[], onBird: boolean, dx = 0, dy = 0) {
      for (const { color, pixels } of layers) {
        assert.match(color, /^(?:#[\da-f]{6}|currentColor)$/);
        for (const [x, y] of pixels) {
          const a = onBird ? perch - x - dx - 1 : x + dx;
          const v = y + dy;
          assert.ok(
            Number.isInteger(a) && a >= -60 && a < 60 && Number.isInteger(v) && v >= -28 && v < 10,
          );
          if (onBird) occupied.add(key(a, v));
          else assert.ok(!occupied.has(key(a, v)), `scenery collides at ${a},${v}`);
        }
      }
    }
    // The perch intentionally crosses in front of the tail and behind the toes.
    check(branch.bark, false);
    check([...b.body, ...b.wing, ...b.feet], true);
    for (const step of [0, 1]) {
      check([...b.head, ...b.top, ...b.beak, ...b.eye, ...b.lid], true, 0, step);
      check(b.tail, true, step);
    }
    check(branch.leaves, false);
    assert.ok(blink >= 3.5 && blink <= 5.5 && bob >= 3.2 && bob <= 5.2);
  }
});

test("paths merge each row of neighbouring pixels into one rectangle", () => {
  assert.equal(
    pixelPath([
      [1, 0],
      [0, 0],
      [3, 0],
      [0, 1],
      [1, 0],
    ]),
    "M0 0h2v1h-2zM3 0h1v1h-1zM0 1h1v1h-1z",
  );
});

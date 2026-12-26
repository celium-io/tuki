import { choice, colors, drawing } from "./parrotPixels.ts";

export const grassWidth = 520;
const flowers = [
  [".w.", "wtw", ".w.", ".G.", "gG.", ".Gg", ".G."],
  [".t.", "tut", ".t.", ".Gg", ".G.", ".G."],
  [".p.", "pwp", ".p.", ".G.", "gG.", ".G."],
];
const details = [
  ["..rrr..", ".rwrrr.", "rrrwrbr", "bbbbbbb", "..uw...", "..uw...", "..uw..."],
  [".rrr..", "rkrrkk", "brrrkw", ".k.k.."],
  [".cc..", "cvvv.", "vvvkk"],
];

export function grass(id: string) {
  const pick = (part: string, count: number) => choice(id, "grass/" + part, count);
  const art = drawing({
    ...colors,
    s: "#22563e",
    m: "#57b33e",
    p: "#ef88bc",
    r: "#ed5057",
    b: "#ad3550",
    c: "#aaa4ad",
    v: "#777687",
  });
  for (let x = 0; x < grassWidth; x++) {
    const height = 2 + pick("height/" + x, 3) + pick("bank/" + Math.floor(x / 9), 2);
    for (let y = 0; y < height; y++) {
      art.set(x, 11 - y, y === height - 1 ? "m" : y === 0 ? "s" : "G");
    }
  }
  for (let x = 2; x < grassWidth - 5; x += 5 + pick("gap/" + x, 7)) {
    const y = 5 + pick("tip/" + x, 3);
    art.stamp(
      x,
      y,
      pick("lean/" + x, 2)
        ? ["....l", "g..g.", ".gmg.", "..G..", "..G.."]
        : ["g....", ".m..g", ".Gmg.", "..G..", "..G.."],
    );
  }
  // The narrowest layouts show the left end. Space details along the strip.
  for (let x = 8, i = 0; x < grassWidth - 28; x += 48, i++) {
    const sprites = i % 2 === 0 ? flowers : details;
    const sprite = sprites[pick("detail/" + x, sprites.length)]!;
    art.stamp(x + pick("offset/" + x, 21), 10 - sprite.length, sprite);
  }
  return art.layers();
}

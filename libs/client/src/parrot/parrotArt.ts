import { parrot } from "./parrot.ts";
import { choice, colors, drawing } from "./parrotPixels.ts";

// Keep the middle of the branch level for every perch.
function branch(tip: number, sprig: number, buds: number) {
  const bark = drawing({ ...colors, h: "#d77a3e", o: "#935335", n: "#693a3a", y: "#ffb75f" });
  for (let x = -58; x <= tip; x++) {
    const y = x > 39 ? -1 : x < -48 ? 2 : x < -34 ? 1 : 0;
    bark.set(x, y, (x + 2) % 9 === 0 ? "y" : "h");
    bark.set(x, y + 1, x % 9 === -3 ? "n" : "o");
    if (x < -40) bark.set(x, y + 2, "n");
  }
  const leaves = drawing(colors);
  leaves.stamp(tip, -6, ["....gll", "..ggggl", ".Ggggg.", ".GGG...", "GG....."]);
  leaves.stamp(tip, 1, ["GG....", ".Ggg..", "..gggl", "...Ggg"]);
  leaves.stamp(sprig - 5, -5, ["lgg...", "lggg..", ".ggG..", "...GG.", "....GG"]);
  if (buds === 0) leaves.stamp(sprig + 1, 2, ["GG...", ".Ggg.", "..ggl", "...gl"]);
  else leaves.stamp(sprig, -6, ["...ll", "..lgg", ".ggg.", ".GG..", "GG...", "G...."]);
  if (buds === 2) leaves.stamp(tip - 5, -8, [".l.", "lgg", "ggg", ".gG", "..G", "..G"]);
  return { bark: bark.layers(true), leaves: leaves.layers(true) };
}

export function parrotScene(id: string) {
  const pick = (part: string, count: number) => choice(id, "scene/" + part, count);
  const perch = pick("perch", 45) - 20;
  // Grow the sprig opposite the bird, clear of its beak and swinging tail.
  const sprig = (perch > 0 ? -30 : 20) + pick("sprig", 8);
  return {
    bird: parrot(id),
    branch: branch(43 + pick("length", 8), sprig, pick("buds", 3)),
    perch,
    blink: (35 + pick("blink", 21)) / 10,
    bob: (32 + pick("bob", 20)) / 10,
  };
}

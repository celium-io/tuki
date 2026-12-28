import { choice, colors, drawing } from "./parrotPixels.ts";

export { pixelPath, type Layer } from "./parrotPixels.ts";

// Head (base, shade, highlight), face, cheek, breast (base, shade), wing,
// flight feathers and tips. Each row keeps a species' colors together.
const plumages = [
  [
    "Scarlet macaw",
    "ff424d c6284f ff9080 fff7e4 ffd9ce ff5953 de2c45 ffd348 2975da 224884",
    "ivory",
  ],
  [
    "Blue-and-gold macaw",
    "288bff 214daa 64dbff fff7e5 ffd9bd ffd049 ed803d 2391ff 2452b5 272b65",
    "onyx",
  ],
  [
    "Rosy-faced lovebird",
    "ff7296 df3b68 ffa7a1 ffbc9a ff9479 c0ef57 74c335 86d941 24a98a 195680",
    "ivory",
  ],
  ["Galah", "ff96bd d85490 ffd0db ffd0ce ffabb7 ff84a8 db4f82 b3accd 777397 48436b", "honey"],
  ["Sun conure", "ff8e25 ec493d ffd143 ffd663 ffab4a ff6036 d82d4c fdcf32 71c441 197183", "onyx"],
  ["Blue budgie", "80dcff 389ee9 c4faff fffcf2 bde8fa 76dffc 41b1ec e7faff 4894f5 4249b9", "honey"],
  [
    "Turquoise parrot",
    "23dfc6 1c9aaf 9bffe8 fff9df c7f5d8 99ee60 44c580 2dd8bd 1b98af 284578",
    "ivory",
  ],
  [
    "Yellow-crested cockatoo",
    "fff9e7 c5bdd8 ffffee fff8ee ffdcb5 fff7d6 ffca66 fffdf1 d1cbe1 7b779f",
    "onyx",
  ],
  [
    "Eclectus",
    "98e433 4eb63e c8fb63 d8fb75 9ae455 97e543 40bd4e 53bc46 139986 24669b",
    "tangerine",
  ],
  [
    "Violet budgie",
    "ba96ff 7653bf e6ccff fff7ef ffe1de cda2ff 946ceb c49aff 8472dd 43398d",
    "honey",
  ],
  [
    "Black cockatoo",
    "504460 352943 826f8a a79abb 87799d 625376 3d334e 695c80 e93755 33263e",
    "ivory",
  ],
  [
    "Rainbow lorikeet",
    "485ff7 3c3daf 5daaff a9dcff 6fa6fa ff7a2e e83146 81d63d 2cb871 1b7581",
    "tangerine",
  ],
  ["Cockatiel", "ffd543 fca43d fff6a1 fff0a9 ffd157 fff3c9 ffc442 fffaf2 cfc7d4 70667e", "ivory"],
  [
    "Green-cheeked conure",
    "478e82 236363 abce69 feeab0 ffd083 ffd94d f45246 95dc38 239569 2360a2",
    "onyx",
  ],
  [
    "Peach-fronted parakeet",
    "76de65 20965e c9fd7c fff7cd ffd877 d1f96a 61b541 39ba72 1a96a8 294980",
    "honey",
  ],
] as const;

const bills = {
  ivory: "fff4ce ffcb85 c77d54",
  honey: "ffda44 ffac28 e56923",
  onyx: "81698d 55405f 3b2b46",
  tangerine: "ff9c32 fa582d c83046",
};

const faces = [
  [
    "....FFF",
    "..FFFFFFFF",
    ".FFFFFFFFFF",
    "FFFFFFFFFFFF",
    "FFFFFFFFFFFF",
    "FFFFFFFFFFFF",
    ".FFFFFFFFFF",
    "..FFFFFFFFF",
    "...FFFFFF",
  ],
  [
    "...FFFFFF",
    "..FFFFFFFFF",
    ".FFFFFFFFFFF",
    "FFFFFFFFFFFF",
    "FFFFFFFFFFFF",
    "FFFFFFFFFFF",
    ".FFFFFFFFFF",
    "..FFFFFFFF",
    "...FFFFFFF",
  ],
  [
    "....FFF",
    "...FFFFFF",
    "..FFFFFFFF",
    ".FFFFFFFFFF",
    "FFFFFFFFFFF",
    "FFFFFFFFFFF",
    ".FFFFFFFFFF",
    "..FFFFFFFF",
    "...FFFFFF",
  ],
];
const wings = [
  [
    "...WWW",
    "..WWWWW",
    ".WHWWWWW",
    "WWWWWWWW",
    "WWWWWWDDD",
    ".WWDDDDDD",
    "..DDDDDDDL",
    "....LLLLLLL",
  ],
  [
    "..WWWW",
    ".WHWWWW",
    "WHWWWWWW",
    "WWWWWWWWW",
    "WWDWWDWWW",
    ".DDDDDDDDL",
    "...DDDDLLL",
    ".....LLLLLL",
  ],
  [
    "...........W",
    "..........WW",
    ".........WWW",
    ".......WWWWD",
    "....WWWWWWDD",
    "..WWWWWWDDD.",
    ".WHWWWDDDD..",
    "WWWWDDDDLL..",
    "WDDDDDLLL...",
    ".DDLLLL.....",
    "..LLL.......",
  ],
  ["...WW", "..WWWWWW", ".WHWWWWWW", "WWWWDWWWWW", "WWDDDDDDDDD", ".DDLLDDLLLL", "..LLLLLLL"],
];
const tails = [
  [
    "BBBBB",
    "WWWWWW",
    ".WWWWWD",
    "..DDDDDL",
    "...DDDDD",
    "....DDDDL",
    ".....DDDL",
    "......DLLL",
    ".......DLLL",
    ".........LL",
  ],
  [
    "BBBBB",
    "BWWWDD",
    ".WWWWDD",
    "..DDDDDL",
    "...DDDLLL",
    "....WDDLLL",
    ".....WWDDLL",
    ".......DDDLL",
    ".........LLL",
    "..........LLL",
    "............L",
  ],
  [
    "BBBBB",
    "WWWWW",
    ".WWWDD",
    "..DDDD",
    "..DDLL",
    "...DLL",
    "...DLL",
    "....LL",
    "....LL",
    "....L",
    "....L",
    "....L",
  ],
];

const crests = [
  undefined,
  [-1, -22, ["....A", ".A.AA", ".AAAA", "AAAA"]],
  [-1, -24, ["......AA", "....AAA", "A..AAa.", "AAAAa", "AAA", "AA"]],
  [-2, -23, [".A..A..A", ".AA.AAAA", "..AAAAA", "..AAAA", "..AAA"]],
] as const;
const ornaments = [
  [0, -22, ["..ss.", "ssSSss", "sSuxSs", ".sSSs", ".s..s"]], // Flower
  [-2, -24, ["ll....ll", "ggg..ggg", "..gggg", "...G", "...G"]], // Sprout
  [-2, -24, ["t..t..t", "ttttttt", "tuvtvut", "ttttttt", "vvvvvvv"]], // Crown
  [0, -23, ["ss...ss", "sSsssSs", "sSuxsSs", "ss.S.ss", "..S.S"]], // Bow
] as const;

export function parrot(id: string) {
  const [species, feathers, bill] = plumages[choice(id, "plumage", plumages.length)]!;
  const palette: Record<string, string> = {
    ...colors,
    p: "#ff887d",
    f: "#ffb462",
    s: "#f45082",
    S: "#cb295a",
    x: "#fff7bf",
    d: "#785250",
  };
  const shades = (feathers + " " + bills[bill]).split(" ");
  [..."AaHFCBbWDLQRT"].forEach((key, i) => {
    palette[key] = "#" + shades[i];
  });

  const tail = drawing(palette);
  tail.stamp(3, -4, tails[choice(id, "tail", tails.length)]!);
  const body = drawing(palette);
  body.stamp(-7, -12, [
    "..BBBBBBBBBBB..",
    ".BBBBBBBBBBBBB.",
    ".BBBBBBBBBBBBB.",
    "BBBBBBBBBBBBBBB",
    "BBBBBBBBBBBBBBB",
    "BbBBBBBBBBBBBBB",
    "bbBBBBBBBBBBBBB",
    "bbbBBBBBBBBBBBB",
    ".bbbBBBBBBBBBB.",
    ".bbbbbbbbbbbbb.",
    "..bbbbbbbbbbb..",
    "...bbbbbbbbb...",
  ]);
  switch (choice(id, "chest", 4)) {
    case 0:
      body.stamp(-5, -6, [".FFF", "FFFFF", ".FFFFF", "..FFF"]);
      break;
    case 1:
      body.stamp(-6, -5, ["bbbbbb", "BBBBBBB", ".BBBBBB"]);
      break;
    case 2:
      body.stamp(-5, -6, ["FF.FF", "..F", "..B"]);
      break;
  }

  const head = drawing(palette);
  head.stamp(-8, -19, [
    ".....HHHHAAA....",
    "...AHHHAAAAAAA..",
    "..AHHAAAAAAAAaa.",
    ".AAAAAAAAAAAAAa.",
    ".AAAAAAAAAAAAAaa",
    "AAAAAAAAAAAAAAaa",
    "AAAAAAAAAAAAAAaa",
    "AAAAAAAAAAAAAaaa",
    "AAAAAAAAAAAAaaaa",
    ".AAAAAAAAAAAaaaa",
    "..AAAAAAAAaaaaa.",
    "...AAAAAaaaaaa..",
    ".....aaaaaaaa...",
  ]);
  head.stamp(-8, -16, faces[choice(id, "face", faces.length)]!);
  head.stamp(-6, -10, ["C", "CCCC", "..CCC"]);
  switch (species) {
    case "Peach-fronted parakeet":
      head.stamp(-6, -18, ["..vvv", ".vvvv", "vvv", "vv"]);
      break;
    case "Blue budgie":
    case "Violet budgie":
      head.stamp(0, -18, ["A.a.", "a.aa", ".a..a"]);
      break;
    case "Blue-and-gold macaw":
    case "Rainbow lorikeet":
      head.stamp(-4, -19, ["ggg", "gg", "g"]);
      break;
  }
  const crested =
    species === "Yellow-crested cockatoo" ||
    species === "Black cockatoo" ||
    species === "Cockatiel";
  head.stamp(-1, -10, crested ? [".vv", "vvvv"] : ["ppp", "pp"]);

  // An ornament replaces the crest on one third of birds.
  const top = drawing(
    species === "Yellow-crested cockatoo" ? { ...palette, A: "#ffe041" } : palette,
  );
  const extra = choice(id, "extra", 12);
  const crest = crested
    ? [2, 3, 2, 3][choice(id, "crown", 4)]!
    : [0, 0, 1, 1, 0, 2, 0, 3][choice(id, "crown", 8)]!;
  const accent = extra >= 8 ? ornaments[extra - 8] : crests[crest];
  if (accent) top.stamp(accent[0], accent[1], accent[2]);

  const beak = drawing(palette);
  const large = [
    "Scarlet macaw",
    "Blue-and-gold macaw",
    "Sun conure",
    "Eclectus",
    "Black cockatoo",
  ].includes(species);
  if (large || choice(id, "bill", 2) === 0) {
    beak.stamp(-12, -13, ["..QQQ", ".wQQQQ", "QQQQRR", "QQQRRR", "QRTkk", "RT.kk", "T"]);
  } else {
    beak.stamp(-11, -13, ["..QQ", ".wQQQ", "QQQQR", "QRRRR", "RTkk", "T"]);
  }

  const eye = drawing(palette);
  const lid = drawing(palette);
  const expression = choice(id, "eye", 5);
  const sleepy = expression === 3;
  if (expression === 4) eye.stamp(-4, -15, [".kk.", "kwkk", "kkkk", "kkkd", ".kk."]);
  else eye.stamp(-4, -14, [".kk.", "kwkk", "kkkk", ".kk."]);
  lid.stamp(-4, -14, sleepy ? [".kk.", "k..k"] : ["k..k", ".kk."]);

  const wing = drawing(palette);
  const pose = choice(id, "wing", wings.length);
  wing.stamp(0, pose === 2 ? -13 : -10, wings[pose]!);
  const feet = drawing(palette);
  feet.stamp(-5, -2, [".kkk..kkk.", "kfffkkfffk", "kfkfkkfkfk", ".k.k..k.k."]);

  return {
    tail: tail.layers(true),
    body: body.layers(true),
    head: head.layers(true),
    top: top.layers(true),
    beak: beak.layers(true),
    eye: eye.layers(),
    lid: lid.layers(),
    sleepy,
    wing: wing.layers(true),
    feet: feet.layers(),
  };
}

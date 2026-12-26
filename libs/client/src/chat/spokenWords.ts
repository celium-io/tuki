import type { Entry } from "../model/model";

// People say symbols in names: "transport dot ts".
const symbols = new Set(["dot", "point", "slash", "dash", "hyphen", "underscore"]);
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");

export const spokenWords = (text: string) =>
  [...new Set(text.split(/[\n,]/).map((word) => word.trim()))].filter(Boolean).slice(0, 100);

// File names mentioned lately, newest first. The speaker can see how they are spelled.
export function namesIn(entries: readonly Entry[]) {
  const names = new Map<string, string>();
  for (const entry of entries.slice(-40).reverse()) {
    const text = [
      "title" in entry && typeof entry.title === "string" ? entry.title : "",
      "text" in entry && typeof entry.text === "string" ? entry.text.slice(0, 20000) : "",
    ].join("\n");
    for (const [match] of text.matchAll(
      /(?<![\p{L}\p{N}_$.-])[\p{L}\p{N}_$][\p{L}\p{N}_$.-]*[\p{L}\p{N}]/gu,
    ))
      if (/[^.]{2}\.[a-z][a-z0-9]{0,4}$/.test(match) && !names.has(plain(match)))
        names.set(plain(match), match);
  }
  return [...names.values()].slice(0, 500);
}

// Where one spoken word can end inside a name: use|Effect, sherpa|onnx, live|preview|ts.
function boundaries(name: string) {
  const ends = new Set<number>();
  let length = 0;
  for (const part of name.split(/[^\p{L}\p{M}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{L})(?=\p{N})/u))
    ends.add((length += plain(part).length));
  return ends;
}

type Token = { text: string; start: number; end: number };
const single = ({ text }: Token) => plain(text).length === 1;
// People say a name word by word or letter by letter: "use effect", "P N P M". "I phone him"
// and "o pão e a manteiga" are ordinary words.
function spokenAs(name: string, said: readonly Token[]) {
  const ends = boundaries(name);
  const letters = said.filter(single);
  if (letters.length === 2 && letters.some(({ text }) => text !== text.toUpperCase())) return false;
  if (said.length > 1 && single(said[0]!) && !single(said[1]!)) return false;
  let length = 0;
  return said.slice(1).every((next, i) => {
    const before = plain(said[i]!.text);
    length += before.length;
    return ends.has(length) || (single(said[i]!) && single(next));
  });
}

// Recognizers write names the way they sound. Restore the spelling when every letter agrees.
// A file name from the chat needs its dot, so "live preview" stays two ordinary words.
export function spellNames(text: string, words: readonly string[], names: readonly string[]) {
  const spellings = new Map<string, { name: string; own: boolean }>();
  for (const [own, list] of [
    [true, words],
    [false, names],
  ] as const)
    for (const name of list) {
      const key = plain(name);
      if (key.length > 1 && !spellings.has(key)) spellings.set(key, { name, own });
    }
  if (!spellings.size) return text;
  const tokens: Token[] = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((match) => ({
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }));
  let result = "";
  let written = 0;
  for (let at = 0; at < tokens.length; at++) {
    const start = tokens[at]!.start;
    for (let last = Math.min(tokens.length, at + 8) - 1; last >= at; last--) {
      const run = tokens.slice(at, last + 1);
      // Never join words across a comma or the end of a sentence.
      if (!run.slice(1).every((next, i) => /^[ ._/-]$/.test(text.slice(run[i]!.end, next.start))))
        continue;
      const end = run.at(-1)!.end;
      const said = run.filter(
        ({ text }, i) => !(i > 0 && i < run.length - 1 && symbols.has(text.toLowerCase())),
      );
      const match = spellings.get(plain(said.map(({ text }) => text).join("")));
      if (!match) continue;
      const dotted = text.slice(start, end).includes(".") || said.length < run.length;
      const isFile = match.name.includes(".") && dotted;
      if (!isFile && !(match.own && spokenAs(match.name, said))) continue;
      result += text.slice(written, start) + match.name;
      written = end;
      at = last;
      break;
    }
  }
  return result + text.slice(written);
}

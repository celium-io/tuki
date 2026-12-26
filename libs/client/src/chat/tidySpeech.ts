const starts = "(?<![\\p{L}\\p{M}\\p{N}'’_./@-])";
const ends = "(?![\\p{L}\\p{M}\\p{N}'’_-]|[./@\"״׳][\\p{L}\\p{N}])";
// Doubling one of these is a stumble in any language that uses it. "Turn it on on the server",
// "what it is is" and the French "il y a a été" are not.
const repeated = new RegExp(`${starts}(I|the|and|we|they|your|our|אני|של)(?: \\1)+${ends}`, "gu");
// In capitals these are abbreviations, and Umm can start a name.
const sounds = "u+h+m*|uhm+|umm+|erm|hmm+|אה+|אממ+";
// "Uh huh" is a yes. Beside a dash or colon, removing the sound would leave the mark dangling.
const alone = `${ends}(?!\\s*(?:[-–—:]|(?:huh|oh)\\b))`;
const opening = `${sounds}|Uh+m*|Umm+(?! \\p{Lu})|Erm|Hmm+`;

// "Um" is an ordinary word in German and Portuguese. Trust it only beside a pause in English.
function englishWords(text: string) {
  if (/(?![A-Za-z])\p{L}/u.test(text)) return 0;
  const words = text.match(/[A-Za-z']+/g) ?? [];
  const known = words.filter((said) =>
    /^(?:the|and|is|are|of|that|this|you|to|it|we|i|i'm|let's|please|what|can|with|not|now|should)$/.test(
      said === "IT" ? "" : said.toLowerCase(),
    ),
  );
  return known.length * 5 >= words.length ? new Set(known.map((w) => w.toLowerCase())).size : 0;
}

// Drop hesitations and stumbles, never a word that could carry meaning.
export function tidySpeech(text: string) {
  const english = englishWords(text);
  const first = `${starts}(?:${opening}${english > 0 ? "|[Uu]m(?=[,.…])" : ""})${alone}`;
  const later = `${starts}(?:${sounds}${english > 1 ? "|um(?=[,.…])" : ""})${alone}`;
  return (
    text
      // A sentence that began with one now begins with its next word.
      .replace(
        new RegExp(
          `((?:^|[.!?…]\\s+|\\n\\s*)["“(]?|["“(])(?=(\\p{Lu}?))(?:${first}[\\s,.!?…]*)+` +
            `(\\p{Ll}[\\p{Ll}'’]*${ends})?`,
          "gu",
        ),
        (_, before: string, capital: string, next = "") =>
          before + (capital ? next.charAt(0).toUpperCase() + next.slice(1) : next),
      )
      // Elsewhere, keep the comma before it. It can separate two halves of a sentence.
      .replace(
        new RegExp(`(,?)\\s*${later}(?:,|…|\\.{3})?(\\s*(?:[.!?…]|$))?`, "gu"),
        (_, comma: string, end?: string) => end?.trimStart() ?? comma,
      )
      .replace(repeated, "$1")
      .replace(/(?<!\S)The(?: the)+(?!\S)/g, "The")
      .trim()
  );
}

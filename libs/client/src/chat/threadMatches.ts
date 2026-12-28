import type { indexReply } from "./visibleText.ts";

export type ReplyIndex = ReturnType<typeof indexReply>;

// Visit rendered phrases first. Only additional source matches, such as
// link destinations or a fence language, need the Markdown source view.
export function threadMatches(text: string, needle: string, index?: ReplyIndex) {
  let visible = 0;
  if (index)
    for (
      let at = index.text.indexOf(needle);
      at >= 0;
      at = index.text.indexOf(needle, at + needle.length)
    )
      visible++;
  const source = text.toLocaleLowerCase();
  let count = 0;
  let span = 0;
  let hidden: number[] | undefined;
  for (let at = source.indexOf(needle); at >= 0; at = source.indexOf(needle, at + needle.length)) {
    if (index && visible) {
      const { spans } = index;
      while (span < spans.length && spans[span + 1]! <= at) span += 2;
      if (span === spans.length || at < spans[span]! || at + needle.length > spans[span + 1]!)
        (hidden ??= []).push(count);
    }
    count++;
  }
  return hidden ? { total: visible + hidden.length, hidden } : { total: visible || count };
}

import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Entry } from "../model/model";

const markdown = unified().use(remarkParse).use(remarkGfm);

export type StreamingMode = "tokens" | "paragraphs" | "messages";

export function isStreaming(entry: Entry, from: number | undefined) {
  return entry.type === "agent" && from !== undefined && entry.position >= from;
}

// Soft wraps, partial lines and ordinary lines of code cannot end a paragraph.
// Keep them out of the Markdown parser, especially during a long reply.
export function paragraphSource(text: string) {
  let end = 0;
  for (const line of text.matchAll(
    /^[ \t>]*(?:(?:`{3}|~{3}|#{1,6}(?:[ \t]|$)).*)?(?:\r\n|\r|(?<!\r)\n)/gm,
  )) {
    end = line.index + line[0].length;
  }
  return text.slice(0, end);
}

export function completeParagraphs(lines: string) {
  if (!lines) return "";
  // Use Answer's block grammar. A blank line inside an open fence belongs
  // to the block, even inside a list. Only a blank line outside it counts.
  // Extend a quote with one blank quoted line for parsing only. Otherwise
  // the end of the input can look like the end of an open quoted fence.
  const indent = /(?:^|[\r\n])([ \t>]*)(?:[`~#].*)?(?:\r\n|\r|\n)$/.exec(lines)?.[1];
  const source = indent?.includes(">") ? lines + indent : lines;
  let tail = markdown.parse(source).children.at(-1);
  while (tail?.type === "list" || tail?.type === "listItem" || tail?.type === "blockquote") {
    if (!tail.children.length) break;
    tail = tail.children.at(-1);
  }
  const start = tail?.position?.start.offset;
  const end = tail?.position?.end.offset;
  if (!tail || start === undefined || end === undefined) return "";
  const gap = lines.slice(end).replaceAll("\r\n", "\n");
  if (
    tail.type === "heading" ||
    tail.type === "thematicBreak" ||
    (tail.type === "code"
      ? gap && /^(?:`{3}|~{3})/.test(lines.slice(start))
      : /[\r\n][ \t>]*[\r\n]/.test(gap))
  )
    return lines;
  // An unfinished block in a list can start after the marker or indentation.
  const prefix = lines.slice(
    0,
    Math.max(lines.lastIndexOf("\n", start - 1), lines.lastIndexOf("\r", start - 1)) + 1,
  );
  return prefix.trim() ? prefix : "";
}

// Find and the virtual rows must see the same text. Keep only the latest
// parsed source for this turn, never a second transcript or an append buffer.
export function replyView(from: number | undefined, mode: StreamingMode) {
  let source = "";
  let visible = "";
  return (entry: Entry): Entry => {
    if (entry.type !== "agent" || !isStreaming(entry, from) || mode === "tokens") return entry;
    if (mode === "paragraphs") {
      const next = paragraphSource(entry.text);
      if (next !== source) {
        visible = completeParagraphs(next);
        source = next;
      }
    }
    return { ...entry, text: visible };
  };
}

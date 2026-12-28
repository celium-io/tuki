import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";
import { decodeHTML } from "entities/decode";
import { formatCallout, inlineMarkup } from "./replyMarkup.ts";

const markdown = unified().use(remarkParse).use(remarkGfm);
type Block = ReturnType<typeof markdown.parse>["children"][number];

export function indexReply(source: string) {
  const markup = inlineMarkup.test(source);
  // Source offsets of visible leaves distinguish a link label from its
  // destination even when both contain the same words.
  const spans: number[] = [];
  const notes = new Map<string, Extract<Block, { type: "footnoteDefinition" }>>();
  const references = new Set<string>();
  function visit(node: Block): string {
    if (node.type === "footnoteDefinition") {
      if (!notes.has(node.identifier)) notes.set(node.identifier, node);
      return "";
    }
    if (node.type === "footnoteReference") references.add(node.identifier);
    if (node.type === "blockquote") {
      const first = node.children[0];
      const lead = first?.type === "paragraph" && first.children[0];
      if (lead && lead.type === "text") lead.value = formatCallout(lead.value) ?? lead.value;
    }
    if ("children" in node) {
      const block = ["list", "listItem", "blockquote", "table", "tableRow"].includes(node.type);
      return node.children.map(visit).join(block ? "\n" : "");
    }
    const text =
      node.type === "html" && markup
        ? decodeHTML(
            node.value
              .replace(/<\/?(?:details|summary)>/gi, "\n")
              .replace(/<\/?(?:kbd|sub)>/gi, ""),
          )
        : toString(node);
    // A hard break, footnote marker or unlabelled image separates words.
    // Only inline formatting tags can disappear between adjacent letters.
    if (!text && node.type !== "html") return "\n";
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (text && start !== undefined && end !== undefined) {
      const raw = source.slice(start, end);
      if (node.type === "image" || node.type === "imageReference") {
        // The parser flattens formatting in alt text. A literal occurrence
        // of that text can belong to the destination or reference instead.
        const close = raw.indexOf(node.type === "image" ? "](" : "][");
        spans.push(start + 2, close < 0 ? end - 1 : start + close);
      } else if (node.type === "code" && /^(?:~~~|```)/.test(raw)) {
        // The language can repeat the entire code sample. Skip the opener
        // and keep a single span for an ordinary, unindented block.
        const lines = raw.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g);
        const body = lines.next().value![0].length;
        const after = raw[body + text.length];
        if (raw.startsWith(text, body) && (!after || after === "\r" || after === "\n"))
          spans.push(start + body, start + body + text.length);
        else {
          // In a quote or list the parser strips a prefix from each line.
          for (const line of text.split(/\r\n?|\n/)) {
            const row = lines.next().value;
            if (!row || !line) continue;
            const right = start + row.index + row[1]!.length;
            spans.push(Math.max(start + row.index, right - line.length), right);
          }
        }
      } else {
        const at = raw.indexOf(text);
        if (at < 0) spans.push(start, end);
        else spans.push(start + at, start + at + text.length);
      }
    }
    return text;
  }

  try {
    const blocks = markdown.parse(source).children.map(visit);
    // Footnotes render once in reference order. Visiting one can enqueue
    // another. Keep the disjoint leaf offsets in source order for raw hits.
    for (const id of references) {
      const note = notes.get(id);
      if (note) blocks.push(...note.children.map(visit));
    }
    if (references.size) spans.sort((a, b) => a - b);
    const text = blocks.join("\n").toLocaleLowerCase();
    // Search uses lowercased offsets. Some letters change length when folded.
    if (source.toLocaleLowerCase().length !== source.length) {
      let from = 0;
      let offset = 0;
      for (let i = 0; i < spans.length; i++) {
        const to = spans[i]!;
        offset += source.slice(from, to).toLocaleLowerCase().length;
        spans[i] = offset;
        from = to;
      }
    }
    return { text, spans };
  } catch {
    const text = source.toLocaleLowerCase();
    return { text, spans: [0, text.length] };
  }
}

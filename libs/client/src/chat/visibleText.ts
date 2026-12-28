import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";

const markdown = unified().use(remarkParse).use(remarkGfm);

export function indexReply(source: string) {
  // Source offsets of visible leaves distinguish a link label from its
  // destination even when both contain the same words.
  const spans: number[] = [];
  function visit(node: ReturnType<typeof markdown.parse>["children"][number]): string {
    if ("children" in node) {
      const block = [
        "list",
        "listItem",
        "blockquote",
        "footnoteDefinition",
        "table",
        "tableRow",
      ].includes(node.type);
      return node.children.map(visit).join(block ? "\n" : "");
    }
    const text =
      node.type === "html"
        ? node.value.replace(/<\/?(?:details|summary)>/gi, "\n").replace(/<\/?(?:kbd|sub)>/gi, "")
        : toString(node, { includeHtml: false });
    // A hard break, footnote marker or unlabelled image separates words.
    // Only inline formatting tags can disappear between adjacent letters.
    if (!text && node.type !== "html") return "\n";
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (text && start !== undefined && end !== undefined) {
      const at = source.slice(start, end).indexOf(text);
      if (at < 0) spans.push(start, end);
      else spans.push(start + at, start + at + text.length);
    }
    return text;
  }

  try {
    const text = markdown.parse(source).children.map(visit).join("\n").toLocaleLowerCase();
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

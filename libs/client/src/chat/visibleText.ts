import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";

const markdown = unified().use(remarkParse).use(remarkGfm);

// Inline children share a line. Separate sibling blocks just as the
// Markdown renderer separates list items, paragraphs and table cells.
function blockText(node: ReturnType<typeof markdown.parse>["children"][number]): string {
  switch (node.type) {
    case "list":
    case "listItem":
    case "blockquote":
    case "footnoteDefinition":
    case "table":
    case "tableRow":
      return node.children.map(blockText).join("\n");
    case "html":
      return node.value.replace(/<\/?(?:details|summary|kbd|sub)>/gi, "");
    default:
      return toString(node, { includeHtml: false });
  }
}

export function visibleText(text: string) {
  try {
    return markdown.parse(text).children.map(blockText).join("\n").toLocaleLowerCase();
  } catch {
    return text.toLocaleLowerCase();
  }
}

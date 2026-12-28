import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";

const markdown = unified().use(remarkParse).use(remarkGfm);

function visibleText(text: string) {
  try {
    return markdown
      .parse(text)
      .children.map((node) =>
        node.type === "html"
          ? node.value.replace(/<\/?(?:details|summary|kbd|sub)>/gi, "")
          : toString(node, { includeHtml: false }),
      )
      .join("\n")
      .toLocaleLowerCase();
  } catch {
    return text.toLocaleLowerCase();
  }
}

// Yield within a single large reply too. Prefer complete lines so inline
// formatting stays together, and cap work even for an unbroken line.
export function* visibleChunks(text: string) {
  const limit = 2048;
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + limit);
    if (end < text.length) {
      const line = text.slice(start, end).lastIndexOf("\n");
      if (line >= 0) end = start + line + 1;
    }
    const chunk = text.slice(start, end);
    yield visibleText(chunk);
    if (end < text.length && chunk.endsWith("\n")) yield "\n";
    start = end;
  }
}

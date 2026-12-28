import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";

const markdown = unified().use(remarkParse).use(remarkGfm);

export function visibleText(text: string) {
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

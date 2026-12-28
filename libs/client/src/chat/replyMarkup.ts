import { decodeHTMLStrict } from "entities/decode";
import type { Handle } from "mdast-util-from-markdown";
import type { Processor } from "unified";

export const inlineMarkup = /<(?:details|summary|kbd|sub)>/i;

// Markdown treats a backslash before punctuation as an escape. In a Windows
// drive path it can be the only separator before a name like _survey.js.
// Read just the destination token, leaving labels, titles and code alone.
export function windowsDestinations(this: Processor) {
  const extensions = (this.data().fromMarkdownExtensions ??= []);
  const destination: Handle = function (token) {
    const url = this.resume();
    const node = this.stack.at(-1);
    if (node?.type !== "link" && node?.type !== "image" && node?.type !== "definition") return;
    const raw = this.sliceSerialize(token);
    // A doubled drive separator signals Markdown escaping throughout the path,
    // including escaped underscores or parentheses within a filename.
    node.url = /^[a-z]:\\(?!\\)/i.test(raw) ? decodeHTMLStrict(raw.replaceAll("\\\\", "\\")) : url;
  };
  extensions.push({
    exit: { resourceDestinationString: destination, definitionDestinationString: destination },
  });
}

export function formatCallout(lead: string) {
  const match = lead.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+|$)/);
  if (!match) return;
  const kind = match[1]!;
  return kind[0] + kind.slice(1).toLowerCase() + ": " + lead.slice(match[0].length);
}

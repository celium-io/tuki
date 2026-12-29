import type { PromptImage } from "@tuki/protocol";

export function documentMarkdown(file: PromptImage) {
  // An imported name may contain a path, control characters or Markdown.
  const name = file.name
    ?.split(/[\\/]/)
    .at(-1)
    ?.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, " ")
    .trim();
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType) ? file.mimeType : "file";
  if (!name || name === "." || name === "..") return "[" + type + "]";
  // A preceding backtick or backslash can swallow an opening code fence.
  // Encode punctuation in the label itself, even between two pieces of Markdown.
  const literal = name
    .replace(/[^\p{L}\p{M}\p{N} .-]/gu, (ch) => "&#" + ch.codePointAt(0) + ";")
    .replace(/www\./gi, (prefix) => prefix.slice(0, 3) + "&#46;");
  return "File · " + literal + " (" + type + ")";
}

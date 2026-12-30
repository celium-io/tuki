import type { PromptImage } from "@tuki/protocol";

export function attachmentName(file: PromptImage) {
  // An imported name may contain a path, control characters or Markdown.
  const name = file.name
    ?.split(/[\\/]/)
    .at(-1)
    ?.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, " ")
    .trim();
  if (!name || name === "." || name === "..") return;
  // A preceding backtick or backslash can swallow an opening code fence.
  // Encode punctuation in the label itself, even between two pieces of Markdown.
  return name
    .replace(/[^\p{L}\p{M}\p{N} .-]/gu, (ch) => "&#" + ch.codePointAt(0) + ";")
    .replace(/www\./gi, (prefix) => prefix.slice(0, 3) + "&#46;");
}

export function documentMarkdown(file: PromptImage) {
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType) ? file.mimeType : "file";
  const name = attachmentName(file);
  return name ? "File · " + name + " (" + type + ")" : "[" + type + "]";
}

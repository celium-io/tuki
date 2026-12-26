export const promptPrefix = "#prompt=";
const limit = 8192;

export function promptLink(origin: string, text: string) {
  const url = new URL(origin);
  if (!/^https?:$/.test(url.protocol)) throw new Error("Open a Tuki host first.");
  const link = url.origin + "/" + promptPrefix + encodeURIComponent(text);
  if (link.length > limit) throw new Error("Shorten the prompt to fit in an 8 KB link.");
  return link;
}

export function pastedPromptHash(text: string) {
  if (!/^https?:\/\/\S+\/#prompt=/.test(text.trim())) return;
  try {
    const url = new URL(text);
    if (url.pathname === "/" && !url.search && url.hash.startsWith(promptPrefix)) return url.hash;
  } catch {
    // Other URLs are ordinary prompt text.
  }
}

export function readPrompt(hash: string) {
  if (!hash.startsWith(promptPrefix) || hash.length > limit) return;
  try {
    const text = decodeURIComponent(hash.slice(promptPrefix.length));
    if (text.trim() && !text.includes("\0")) return text;
  } catch {
    // Malformed escapes are never interpreted as authentication tokens.
  }
}

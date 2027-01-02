import type { Host } from "../host/host";
import type { PromptImage, Prompt } from "@tuki/protocol";
import { delegationNotice, type Thread, type Entry } from "../model/model.ts";
export * from "../model/model.ts";

// Embedded terminals report output separately, sometimes after a line of input.
export function workText(entry: Extract<Entry, { type: "work" }>) {
  const text = entry.text ?? "";
  const split = entry.hasInput ? text.indexOf("\n") : -1;
  const input = entry.hasInput ? text.slice(0, split < 0 ? undefined : split) : "";
  const output = entry.hasInput ? (split < 0 ? "" : text.slice(split + 1)) : text;
  return {
    input,
    output: entry.terminalId && output === "Terminal " + entry.terminalId ? "" : output,
  };
}

export function commandText(name: string) {
  return /^[/$]/.test(name) ? name : "/" + name;
}

export function wakeLabel(entry: Extract<Entry, { type: "user" }>) {
  if (entry.wakeId?.startsWith("pull:")) return "Pull request follow-up";
  if (delegationNotice(entry) === "question") return "A delegated task needs input";
  const count = entry.wakeChildren?.length;
  return count
    ? count + " delegated " + (count === 1 ? "task" : "tasks") + " finished"
    : "Delegated work finished";
}

const childRoles = { user: "User", agent: "Agent", thought: "Reasoning" };

export function inCurrentSession(thread: Thread | undefined, entry: Entry) {
  return entry.position > (thread?.handoffPosition ?? thread?.restoredThrough ?? -1);
}

export function childMessages(entry: Extract<Entry, { type: "subagent" }>) {
  return (entry.messages ?? []).flatMap(({ role, messageId, text, attachments }, index) =>
    text || attachments.length
      ? [
          {
            key: role ? role + ":" + messageId : index,
            label: role ? childRoles[role] : undefined,
            text,
            attachments,
          },
        ]
      : [],
  );
}

// A saved paste shares the editor's UTF-16 offsets. Older conversations
// have no placement information, so preserve each viewer's original layout.
export function promptParts({ text, images, fileOffsets }: Prompt, fallback: number) {
  if (!images?.length) return [text];
  const positioned =
    fileOffsets?.length === images.length &&
    fileOffsets.every(
      (at, i) => Number.isInteger(at) && at >= (fileOffsets[i - 1] ?? 0) && at <= text.length,
    );
  const parts: (string | PromptImage)[] = [];
  let start = 0;
  for (const [i, image] of images.entries()) {
    const end = positioned ? fileOffsets[i]! : fallback;
    if (end > start) parts.push(text.slice(start, end));
    parts.push(image);
    start = end;
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

export type UserPrompt = Extract<Entry, { type: "user" }>;

// Match the text nodes in the bubble, including the space after a document.
export function documentLabel(file: PromptImage, next?: string | PromptImage) {
  return (
    "[" +
    (file.name || file.mimeType) +
    "]" +
    (next && (typeof next !== "string" || !/^\s/.test(next)) ? " " : "")
  );
}

export function promptSearchText(entry: UserPrompt) {
  if (entry.continuation || !entry.images?.length) return entry.text;
  return promptParts(entry, 0)
    .map((part, i, parts) =>
      typeof part === "string" ? part : playable(part) ? "" : documentLabel(part, parts[i + 1]),
    )
    .join("");
}

export function playable({ mimeType, stored }: Pick<PromptImage, "mimeType" | "stored">) {
  return !stored && (isTranscriptImage(mimeType) || /^video\/(mp4|webm)$/.test(mimeType));
}

export function isTranscriptImage(mimeType: string) {
  return /^image\/(png|jpeg|gif|webp)$/.test(mimeType);
}

export async function exportMarkdown(host: Host, thread: Thread, entries: Entry[]) {
  const agents = host.agents.getState().all;
  const { threadMarkdown } = await import("./threadMarkdown.ts");
  if (host.lifetime.signal.aborted) return;
  return host.platform.exportThread(threadMarkdown(thread, entries, agents));
}

export { basename } from "../model/projects.ts";
export const imageUrl = (image: PromptImage) => "data:" + image.mimeType + ";base64," + image.data;

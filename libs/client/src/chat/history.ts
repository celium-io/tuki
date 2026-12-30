import { attachmentName, documentMarkdown } from "./documentMarkdown.ts";
import type { PromptImage, Prompt } from "@tuki/protocol";
import { delegationNotice, type Thread, type Entry } from "../model/model.ts";
export * from "../model/model.ts";
import { providerName } from "../agents/agents.ts";
import type { InstalledAgent } from "../platform/session";

export function commandText(name: string) {
  return /^[/$]/.test(name) ? name : "/" + name;
}

export function wakeLabel(entry: Extract<Entry, { type: "user" }>) {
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
      typeof part === "string"
        ? part
        : part.mimeType.startsWith("image/")
          ? ""
          : documentLabel(part, parts[i + 1]),
    )
    .join("");
}

export function isTranscriptImage(mimeType: string) {
  return /^image\/(png|jpeg|gif|webp)$/.test(mimeType);
}

function attachmentMarkdown(file: PromptImage) {
  if (!isTranscriptImage(file.mimeType) || !file.data) return documentMarkdown(file);
  // Like the viewer, accept wrapped or unpadded base64. Keep Markdown delimiters
  // out of the destination without decoding a second copy of the image.
  const data = file.data.replace(/[ \t\n\f\r]/g, "");
  const remainder = data.length % 4;
  if (remainder === 1 || (remainder && data.endsWith("=")) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
    return documentMarkdown(file);
  const url = imageUrl({ mimeType: file.mimeType, data });
  return "![" + (attachmentName(file) ?? "Attachment") + "](" + url + ")";
}

function afterText(files?: PromptImage[]) {
  return files?.length ? "\n\n" + files.map(attachmentMarkdown).join("\n\n") : "";
}

export function threadMarkdown(thread: Thread, entries: Entry[], agents: InstalledAgent[]) {
  let provider = entries.find((e) => e.type === "handoff")?.from ?? thread.provider;
  const lines = entries.map((entry) => {
    switch (entry.type) {
      case "delegation":
        return "Subthread: " + entry.title;
      case "thought":
        return "### Reasoning\n\n" + entry.text + afterText(entry.images);
      case "extension":
        return "Agent extension / " + entry.name + " / " + entry.owner;
      case "work":
      case "activity":
        return [
          "### " + [entry.owner, entry.title].filter(Boolean).join(" / "),
          entry.text,
          ...(entry.attachments ?? []).map(attachmentMarkdown),
        ]
          .filter(Boolean)
          .join("\n\n");
      case "subagent":
        return [
          "### " + (entry.title ?? "Subagent"),
          entry.description,
          entry.transcript,
          ...(entry.attachments ?? []).map(attachmentMarkdown),
          ...childMessages(entry).map(({ label, text, attachments }) =>
            [label && "**" + label + "**", text, ...attachments.map(attachmentMarkdown)]
              .filter(Boolean)
              .join("\n\n"),
          ),
        ]
          .filter(Boolean)
          .join("\n\n");
      case "media":
        return attachmentMarkdown(entry);
      case "handoff":
        provider = entry.to;
        return "> " + providerName(entry.from, agents) + " → " + providerName(entry.to, agents);
      case "agent":
        return (
          "## " + providerName(provider, agents) + afterText(entry.images) + "\n\n" + entry.text
        );
      case "user":
        if (delegationNotice(entry)) return "> " + wakeLabel(entry);
        return (
          "## You\n\n" +
          promptParts(entry, entry.text.length)
            .map((part) => {
              if (typeof part === "string") return part;
              const attachment = attachmentMarkdown(part);
              return entry.fileOffsets ? attachment : "\n\n" + attachment;
            })
            .join("")
        );
      case "visual":
        return "### " + entry.title + "\n\n~~~~html\n" + entry.html + "\n~~~~";
      case "plan":
        return entry.entries
          .map((e) => "- [" + (e.status === "completed" ? "x" : " ") + "] " + e.content)
          .join("\n");
      case "tool":
        return (
          "**" +
          entry.title +
          "** (" +
          entry.status +
          ")\n\n~~~~\n" +
          entry.detail +
          "\n~~~~" +
          afterText(entry.attachments)
        );
      case "notice":
        return "> " + entry.text;
    }
  });
  return ["# " + thread.title, ...lines].join("\n\n");
}

export { basename } from "../model/projects.ts";
export const imageUrl = (image: PromptImage) => "data:" + image.mimeType + ";base64," + image.data;

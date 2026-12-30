import remarkParse from "remark-parse";
import { unified } from "unified";
import type { PromptImage } from "@tuki/protocol";
import { providerName } from "../agents/agents.ts";
import { delegationNotice, type Thread, type Entry } from "../model/model.ts";
import type { InstalledAgent } from "../platform/session";
import { documentMarkdown } from "./documentMarkdown.ts";
import { childMessages, promptParts, type UserPrompt, wakeLabel } from "./history.ts";

const markdown = unified().use(remarkParse);

// A multiline title can start a block before the message itself.
function singleLine(text: string) {
  return text.replace(/[\r\n]+/g, " ");
}

function closingFence(text: string) {
  if (!/^ {0,3}(?:`{3}|~{3})/m.test(text)) return "";
  // Only an open top-level fence can consume the next heading as code.
  // Let CommonMark handle lists, quotes and examples inside longer fences.
  // A pasted byte order mark is ordinary text after the speaker heading.
  const probe = "\n" + text + "\n\n#";
  const last = markdown.parse(probe).children.at(-1);
  if (last?.type !== "code") return "";
  const fence = probe.slice(last.position!.start.offset).match(/^(?:`{3,}|~{3,})/)?.[0];
  return fence ? (/[\r\n]$/.test(text) ? "" : "\n") + fence : "";
}

function messageMarkdown(text: string) {
  return text + closingFence(text);
}

function attachment(file: PromptImage) {
  return file.mimeType.startsWith("image/")
    ? "![Attachment](data:" + singleLine(file.mimeType) + ";base64," + file.data + ")"
    : documentMarkdown(file);
}

function promptMarkdown(entry: UserPrompt) {
  if (!entry.images?.length) return messageMarkdown(entry.text);
  if (!entry.fileOffsets) {
    return [messageMarkdown(entry.text), ...entry.images.map(attachment)].join("\n\n");
  }
  const parts = promptParts(entry, entry.text.length);
  // Preserve inline placement without feeding image bytes to the parser.
  const probe = parts
    .map((part) => (typeof part === "string" ? part : attachment({ ...part, data: "" })))
    .join("");
  return (
    parts.map((part) => (typeof part === "string" ? part : attachment(part))).join("") +
    closingFence(probe)
  );
}

function literalBlock(text: string, language = "") {
  let length = 4;
  for (const match of text.matchAll(/~{4,}/g)) length = Math.max(length, match[0].length + 1);
  const fence = "~".repeat(length);
  return fence + language + "\n" + text + "\n" + fence;
}

export function threadMarkdown(thread: Thread, entries: Entry[], agents: InstalledAgent[]) {
  let provider = entries.find((e) => e.type === "handoff")?.from ?? thread.provider;
  const lines = entries.map((entry) => {
    switch (entry.type) {
      case "delegation":
        return "Subthread: " + singleLine(entry.title);
      case "thought":
        return "### Reasoning\n\n" + messageMarkdown(entry.text);
      case "extension":
        return singleLine("Agent extension / " + entry.name + " / " + entry.owner);
      case "work":
      case "activity":
        return [
          "### " + singleLine([entry.owner, entry.title].filter(Boolean).join(" / ")),
          entry.type === "work" && entry.text
            ? literalBlock(entry.text)
            : messageMarkdown(entry.text),
          ...(entry.attachments ?? []).map((file) => "[" + singleLine(file.mimeType) + "]"),
        ]
          .filter(Boolean)
          .join("\n\n");
      case "subagent":
        return [
          "### " + singleLine(entry.title ?? "Subagent"),
          entry.description && messageMarkdown(entry.description),
          entry.transcript && messageMarkdown(entry.transcript),
          ...childMessages(entry).map(({ label, text, attachments }) =>
            [
              label && "**" + label + "**",
              messageMarkdown(text),
              ...attachments.map((file) => "[" + singleLine(file.mimeType) + "]"),
            ]
              .filter(Boolean)
              .join("\n\n"),
          ),
        ]
          .filter(Boolean)
          .join("\n\n");
      case "media":
        return "[" + singleLine(entry.mimeType) + "]";
      case "handoff":
        provider = entry.to;
        return singleLine(
          "> " + providerName(entry.from, agents) + " → " + providerName(entry.to, agents),
        );
      case "agent":
        return (
          "## " + singleLine(providerName(provider, agents)) + "\n\n" + messageMarkdown(entry.text)
        );
      case "user":
        if (delegationNotice(entry)) return "> " + wakeLabel(entry);
        return "## You\n\n" + promptMarkdown(entry);
      case "visual":
        return "### " + singleLine(entry.title) + "\n\n" + literalBlock(entry.html, "html");
      case "plan":
        return entry.entries
          .map((e) =>
            messageMarkdown("- [" + (e.status === "completed" ? "x" : " ") + "] " + e.content),
          )
          .join("\n");
      case "tool":
        return (
          singleLine("**" + entry.title + "** (" + entry.status + ")") +
          "\n\n" +
          literalBlock(entry.detail)
        );
      case "notice":
        return messageMarkdown("> " + entry.text);
    }
  });
  return ["# " + singleLine(thread.title), ...lines].join("\n\n");
}

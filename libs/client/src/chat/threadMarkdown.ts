import remarkParse from "remark-parse";
import { unified } from "unified";
import { providerName } from "../agents/agents.ts";
import { delegationNotice, type Thread, type Entry } from "../model/model.ts";
import type { InstalledAgent } from "../platform/session";
import { documentMarkdown } from "./documentMarkdown.ts";
import { childMessages, promptParts, wakeLabel } from "./history.ts";

const markdown = unified().use(remarkParse);

// A multiline title can start a block before the message itself.
function singleLine(text: string) {
  return text.replace(/[\r\n]+/g, " ");
}

function messageMarkdown(text: string) {
  if (!/^ {0,3}(?:`{3}|~{3})/m.test(text)) return text;
  // Only an open top-level fence can consume the next heading as code.
  // Let CommonMark handle lists, quotes and examples inside longer fences.
  const last = markdown.parse(text + "\n\n#").children.at(-1);
  if (last?.type !== "code") return text;
  const fence = text.slice(last.position!.start.offset).match(/^(?:`{3,}|~{3,})/)?.[0];
  if (!fence) return text;
  return text + (/[\r\n]$/.test(text) ? "" : "\n") + fence;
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
          ...(entry.attachments ?? []).map((file) => "[" + file.mimeType + "]"),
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
              ...attachments.map((file) => "[" + file.mimeType + "]"),
            ]
              .filter(Boolean)
              .join("\n\n"),
          ),
        ]
          .filter(Boolean)
          .join("\n\n");
      case "media":
        return "[" + entry.mimeType + "]";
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
        return (
          "## You\n\n" +
          messageMarkdown(
            promptParts(entry, entry.text.length)
              .map((part) => {
                if (typeof part === "string") return part;
                const attachment = part.mimeType.startsWith("image/")
                  ? "![Attachment](data:" + part.mimeType + ";base64," + part.data + ")"
                  : documentMarkdown(part);
                return entry.fileOffsets ? attachment : "\n\n" + attachment;
              })
              .join(""),
          )
        );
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

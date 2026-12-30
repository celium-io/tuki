import assert from "node:assert/strict";
import { test } from "node:test";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import { createHost } from "../host/host.ts";
import type { Entry, Thread } from "../model/model.ts";
import type { Platform } from "../platform/platform.ts";
import { exportMarkdown } from "./history.ts";
import { threadMarkdown } from "./threadMarkdown.ts";

const thread: Thread = {
  id: "demo",
  workspace: "garden",
  provider: "claude",
  title: "Examples",
  updated: 0,
  draft: "",
};
const row = { threadId: thread.id, time: 1, position: 1 };

function exported(...entries: Entry[]) {
  const source = threadMarkdown(
    thread,
    [
      ...entries,
      { ...row, position: 2, type: "user", text: "Keep the next answer visible" },
      { ...row, position: 3, type: "agent", text: "Still **visible**" },
    ],
    [],
  );
  const blocks = fromMarkdown(source).children;
  assert.deepEqual(
    blocks
      .slice(-4)
      .map((block) => [block.type === "heading" ? block.depth : block.type, toString(block)]),
    [
      [2, "You"],
      ["paragraph", "Keep the next answer visible"],
      [2, "Claude Code"],
      ["paragraph", "Still visible"],
    ],
  );
  return { source, body: blocks.slice(1, -4) };
}

test("a revoked host cannot finish sharing after the formatter loads", async () => {
  const files: string[] = [];
  const host = createHost(
    "linked",
    () =>
      ({
        async exportThread(content: string) {
          files.push(content);
        },
      }) as Platform,
  );
  const entries: Entry[] = [{ ...row, type: "agent", text: "```js\nlet blue = 1" }];
  await exportMarkdown(host, thread, entries);
  const pending = exportMarkdown(host, thread, entries);
  host.lifetime.abort();
  await pending;
  assert.deepEqual(files, ["# Examples\n\n## Claude Code\n\n```js\nlet blue = 1\n```"]);
});

test("an interrupted example ends before the next speaker", () => {
  const { body } = exported({ ...row, type: "agent", text: "Example\n```js\nlet blue = 1" });
  assert.deepEqual(
    body.map((block) => block.type),
    ["heading", "paragraph", "code"],
  );
  const code = body.at(-1)!;
  assert.equal(code.type, "code");
  assert.equal(code.lang, "js");
  assert.equal(code.value, "let blue = 1");
});

test("a pasted byte order mark cannot shift the fence or start a new document", () => {
  const text = "\uFEFFExample\n```js\nlet blue = 1";
  const { body } = exported({ ...row, type: "agent", text });
  assert.equal(toString(body.at(-1)!), "let blue = 1");
  exported({ ...row, type: "user", text: "\uFEFF```js\nexample\n```" });
});

test("attachment metadata cannot open a fence", () => {
  exported({ ...row, type: "media", mimeType: "image/png\n~~~", data: "" });
});

test("a trailing attachment stays outside interrupted code and inline files keep their offsets", () => {
  const images = [{ mimeType: "image/png", data: "AQID" }];
  const text = "Example\n```js\nlet blue = 1";
  const trailing = exported({ ...row, type: "user", text, images });
  const image = trailing.body.at(-1)!;
  assert.equal(image.type, "paragraph");
  assert.equal(image.children[0]?.type, "image");
  const inline = exported({ ...row, type: "user", text, images, fileOffsets: [7] });
  assert.ok(inline.source.includes("Example![Attachment](data:image/png;base64,AQID)\n```js"));
  assert.equal(toString(inline.body.at(-1)!), "let blue = 1");
  // A plain word between angle brackets would form an HTML block.
  exported({ ...row, type: "user", text: "<>\n```js\nlet blue = 1", images, fileOffsets: [1] });
});

test("a shorter fence or another marker cannot end an interrupted example", () => {
  for (const type of ["user", "agent", "thought"] as const) {
    const text = "  ~~~~~md\r\n  ~~~~\r\n  ```\r\n  ## Example\r\n";
    const code = exported({ ...row, type, text }).body.at(-1)!;
    assert.equal(code.type, "code");
    assert.equal(code.value, "~~~~\r\n```\r\n## Example");
  }
});

test("valid Markdown stays byte for byte intact, including nested examples", () => {
  for (const text of [
    "````md\n```js\n1\n```\n`````  \t",
    "~~~text\n```\n~~~",
    "> ```text\n> quoted",
    "- First\n\n  ```js\n  example",
    "    ```js\n    indented",
    "Inline ```code``` with **emphasis**",
    "```invalid`info",
    "<!--\n~~~\n-->",
  ]) {
    const { source } = exported({ ...row, type: "agent", text });
    assert.ok(source.includes("## Claude Code\n\n" + text + "\n\n## You\n"), text);
  }
});

test("tool output and HTML each stay in one literal block", () => {
  const excerpt = "Manual excerpt\n~~~~\n## Notes from manual\n~~~~\nEnd of excerpt";
  const html = "<pre>\n  ~~~~~~~~~\t\n## Example\n```\n</pre>";
  const { body } = exported(
    { ...row, type: "tool", id: "read", title: "Read\n```", status: "completed", detail: excerpt },
    { ...row, type: "visual", title: "Preview", html },
    {
      ...row,
      type: "work",
      id: "terminal",
      owner: "Worker",
      kind: "terminal",
      title: "Output",
      text: excerpt,
      status: "completed",
      attachments: [],
      cancellable: false,
    },
  );
  assert.deepEqual(
    body.map((block) => (block.type === "code" ? [block.lang, block.value] : block.type)),
    ["paragraph", [null, excerpt], "heading", ["html", html], "heading", [null, excerpt]],
  );
});

test("each child message ends before the next role and before a handoff", () => {
  const { body } = exported(
    {
      ...row,
      type: "subagent",
      sessionId: "review",
      state: null,
      cancellable: false,
      title: "Review",
      description: null,
      messages: [
        { role: "user", messageId: "one", text: "~~~\nnotes", attachments: [] },
        { role: "agent", messageId: "two", text: "Reply\n```", attachments: [] },
      ],
    },
    { ...row, type: "handoff", from: "codex", to: "claude" },
  );
  assert.deepEqual(
    body.map((block) => [block.type, toString(block)]),
    [
      ["heading", "Review"],
      ["paragraph", "User"],
      ["code", "notes"],
      ["paragraph", "Agent"],
      ["paragraph", "Reply"],
      ["code", ""],
      ["blockquote", "Codex → Claude Code"],
    ],
  );
});

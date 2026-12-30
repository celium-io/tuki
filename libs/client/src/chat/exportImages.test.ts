import assert from "node:assert/strict";
import { test } from "node:test";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Entry, Thread } from "../model/model.ts";
import { threadMarkdown } from "./threadMarkdown.ts";

const thread: Thread = {
  id: "colors",
  workspace: "studio",
  provider: "demo",
  title: "Palette",
  updated: 1,
  draft: "",
};
const row = { threadId: thread.id, position: 1, time: 1 };
const image = (id: number, mimeType = "image/png") => ({ mimeType, data: btoa(String(id)) });

function images(markdown: string) {
  return fromMarkdown(markdown).children.flatMap((block) =>
    block.type === "paragraph" ? block.children.filter((node) => node.type === "image") : [],
  );
}

test("Markdown preserves each image in transcript order, including saved child messages", () => {
  const task = { ...row, id: "check", title: "Survey", status: "completed", text: "Checked" };
  const entries: Entry[] = [
    { ...row, type: "user", text: "ab", fileOffsets: [1], images: [image(1)] },
    { ...row, type: "media", ...image(2) },
    { ...row, type: "agent", text: "Reply", images: [image(3), image(4)] },
    { ...row, type: "thought", text: "Reason", images: [image(5)] },
    { ...task, type: "tool", detail: "Output", attachments: [image(6)] },
    {
      ...task,
      type: "work",
      kind: "tool",
      owner: "root",
      cancellable: false,
      attachments: [image(7)],
    },
    { ...task, type: "activity", append: false, attachments: [image(8)] },
    {
      ...row,
      type: "subagent",
      sessionId: "worker",
      title: "Review",
      description: null,
      state: "Idle",
      cancellable: false,
      transcript: "Earlier",
      attachments: [image(9)],
      messages: [
        { text: "", attachments: [image(10)] },
        { role: "agent", messageId: "result", text: "Later", attachments: [image(11)] },
      ],
    },
  ];
  const markdown = threadMarkdown(thread, entries, []);
  assert.deepEqual(
    images(markdown).map((node) => node.url),
    Array.from({ length: 11 }, (_, i) => "data:image/png;base64," + image(i + 1).data),
  );
  assert.ok(markdown.includes("a![Attachment](data:image/png;base64,MQ==)b"));
});

test("unfinished code cannot swallow a reply image or the next speaker", () => {
  const markdown = threadMarkdown(
    thread,
    [
      { ...row, type: "agent", text: "Example\n```js\nlet n = 1" },
      { ...row, type: "media", ...image(1) },
      { ...row, type: "user", text: "Continue" },
    ],
    [],
  );
  assert.deepEqual(
    images(markdown).map((node) => node.url),
    ["data:image/png;base64,MQ=="],
  );
  assert.equal(fromMarkdown(markdown).children.at(-2)?.type, "heading");
});

test("export accepts the same wrapped and unpadded base64 as the viewer", () => {
  const markdown = threadMarkdown(
    thread,
    [
      { ...row, type: "media", mimeType: "image/png", data: "A\r\nQ== " },
      { ...row, type: "media", mimeType: "image/png", data: "Ag" },
    ],
    [],
  );
  assert.deepEqual(
    images(markdown).map((node) => atob(node.url.split(",")[1]!)),
    ["\x01", "\x02"],
  );
});

test("image names stay literal and only supported inline data becomes an image", () => {
  const name = "folder\\private/plot](link)![x]\u202e.png";
  for (const mimeType of ["image/jpeg", "image/webp", "image/png", "image/gif"]) {
    const file = { ...image(1, mimeType), name };
    const markdown = threadMarkdown(
      thread,
      [{ ...row, type: "agent", text: "", images: [file] }],
      [],
    );
    const nodes = images(markdown);
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0]!.alt, "plot](link)![x] .png");
    assert.equal(nodes[0]!.url, "data:" + mimeType + ";base64," + file.data);
  }
  const files = [
    { mimeType: "image/png", data: "", name: "missing.png" },
    { mimeType: "image/png", data: "AQ==)![bad](external" },
    { mimeType: "image/png", data: "A===" },
    { mimeType: "image/png", data: "A" },
    { mimeType: "image/png", data: "AQ=" },
    { mimeType: "image/png", data: " \n " },
    ...["image/svg+xml", "image/png](bad)", "application/pdf", "audio/wav"].map((mimeType) => ({
      mimeType,
      data: btoa("private bytes"),
    })),
  ];
  const markdown = threadMarkdown(
    thread,
    [
      { ...row, type: "user", text: "Prompt", images: files },
      {
        ...row,
        type: "activity",
        id: "output",
        title: "Review",
        text: "",
        append: false,
        attachments: files,
      },
      { ...row, type: "media", mimeType: "image/png", data: "" },
    ],
    [],
  );
  assert.deepEqual(images(markdown), []);
  assert.doesNotMatch(markdown, /data:|external|bad|A===/);
  assert.ok(!markdown.includes(btoa("private bytes")));
  assert.match(markdown, /missing\.png \(image\/png\)/);
  assert.match(markdown, /\[image\/png\]/);
});

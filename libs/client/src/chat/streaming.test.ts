import assert from "node:assert/strict";
import test from "node:test";
import { paragraphSource, completeParagraphs, replyView } from "./streaming.ts";

const visible = (text: string) => completeParagraphs(paragraphSource(text));

test("chunk endings, soft wraps and a long unfinished paragraph never flush text", () => {
  const first = "Start **here**.\nNext line.\n \t\n";
  for (let i = 0; i < first.length; i++) assert.equal(visible(first.slice(0, i)), "");
  assert.equal(visible(first), first);
  assert.equal(visible(first + "word ".repeat(30000)), first);
  assert.equal(visible(first + "Second\r\n\r\nThird"), first + "Second\r\n\r\n");
  assert.equal(visible("One\rTwo\r\rThree"), "One\rTwo\r\r");
});

test("a split closing fence, inner blank lines and shorter fences keep the block together", () => {
  for (const marker of ["`", "~"]) {
    const fence = marker.repeat(4);
    const first = "Before\n\n";
    const code = fence + "ts\nconst n = 1;\n\n" + marker.repeat(3) + "\n\n" + fence + "\n";
    for (let i = 0; i < code.length; i++) assert.equal(visible(first + code.slice(0, i)), first);
    assert.equal(visible(first + code + "After"), first + code);
    assert.equal(visible(first + code + "After\n\nMore"), first + code + "After\n\n");
  }
});

test("nested fences and incomplete lists stay together, and an empty prefix creates no bubble", () => {
  assert.equal(visible("> ~~~js\n> a\n>\n"), "");
  assert.equal(visible("- ~~~js\n  a\n\n"), "");
  assert.equal(visible("First\n\n- next\n"), "First\n\n");
  assert.equal(visible("\n\n   pending\n"), "");
  assert.equal(visible("First\r\n"), "");
  assert.equal(visible("# Heading\nNext"), "# Heading\n");
});

test("quoted paragraphs and nested fences appear before the enclosing block ends", () => {
  const first = "> First line\n> still here\n>\n";
  assert.equal(visible(first + "> More"), first);
  assert.equal(visible("Before\n\n>\n"), "Before\n\n");
  assert.equal(visible("> > First\n> >\n> > More"), "> > First\n> >\n");
  for (const [open, body, end] of [
    ["> ~~~~js\n", "> work()\n>\n> ~~~\n", "> ~~~~\n"],
    ["- ~~~~js\n", "  work()\n\n  ~~~\n", "  ~~~~\n"],
    ["> - ~~~~js\n", ">   work()\n>\n>   ~~~\n", ">   ~~~~\n"],
  ] as const) {
    const code = open + body + end;
    for (let i = 0; i < code.length; i++) assert.equal(visible(code.slice(0, i)), "");
    assert.equal(visible(code + "Next"), code);
  }
});

test("appending a loose list or indented code cannot retract a settled paragraph", () => {
  for (const source of [
    "- First\n\n- Second\n\n",
    "- First\n\n  Second\n",
    "- First\n\n  ~~~\n  text\n\n",
    "First\n\n    code\n\n    more\n",
  ]) {
    let previous = "";
    for (let i = 0; i <= source.length; i++) {
      const next = visible(source.slice(0, i));
      assert.ok(next.startsWith(previous));
      previous = next;
    }
  }
  assert.equal(visible("- First\n\n- Second\n"), "- First\n\n");
  assert.equal(visible("First\n\n    code\n\n"), "First\n\n");
});

test("an agent reply stays live across intervening work, paging and steering", () => {
  const entry = { type: "agent", threadId: "chat", text: "Hello", position: 12, time: 0 } as const;
  assert.deepEqual(replyView(0, "messages")(entry), { ...entry, text: "" });
  assert.deepEqual(replyView(12, "paragraphs")(entry), { ...entry, text: "" });
  assert.equal(replyView(13, "messages")(entry), entry);
  assert.equal(replyView(undefined, "paragraphs")(entry), entry);
  assert.equal(replyView(0, "tokens")(entry), entry);
  const user = { ...entry, type: "user" } as const;
  assert.equal(replyView(0, "messages")(user), user);
});

test("soft-wrapped Markdown never sends the growing paragraph to the parser", () => {
  const text = "Start.\n\n" + "A [link](https://example.org) within this line.\n".repeat(1500);
  assert.equal(paragraphSource(text), "Start.\n\n");
  assert.equal(paragraphSource(text.replaceAll("\n", "\r\n")), "Start.\r\n\r\n");
});

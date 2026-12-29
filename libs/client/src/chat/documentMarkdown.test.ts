import { test } from "node:test";
import assert from "node:assert/strict";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import { documentMarkdown } from "./documentMarkdown.ts";

const file = { mimeType: "text/plain", data: "cHJpdmF0ZQ==" };

test("exporting a document keeps the name literal even next to inline Markdown", () => {
  for (const name of [
    "![label](image.png).txt",
    "a``b &amp; <b>.txt",
    "[url](file).txt",
    "תמונה.txt",
  ]) {
    const label = documentMarkdown({ ...file, name });
    for (const before of ["a ", "a`", "a\\"]) {
      const paragraph = fromMarkdown(before + label + " end").children[0]!;
      assert.equal(paragraph.type, "paragraph");
      assert.deepEqual(
        paragraph.children.map((child) => child.type),
        ["text"],
      );
      assert.ok(toString(paragraph).endsWith(name + " (text/plain) end"));
    }
  }
});

test("a document label omits paths, direction overrides, line breaks and bytes", () => {
  assert.equal(
    documentMarkdown({ ...file, name: "folder\\nested/one\nfile\u202e.txt" }),
    "File · one file .txt (text/plain)",
  );
  assert.equal(documentMarkdown(file), "[text/plain]");
  assert.equal(documentMarkdown({ ...file, mimeType: "[bad](target)" }), "[file]");
});

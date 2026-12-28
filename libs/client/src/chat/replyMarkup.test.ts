import assert from "node:assert/strict";
import test from "node:test";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { windowsDestinations } from "./replyMarkup.ts";

test("drive path separators survive Markdown escapes in links, images and definitions", () => {
  const parser = unified().use(remarkParse).use(remarkGfm).use(windowsDestinations);
  const tree = parser.parse(
    '[map](D:\\work\\_survey\\units.js:73 "Units") ![plot](C:\\_site\\.plot.png) ' +
      "[site](https://example.invalid/a\\_b) [title][note]\n\n" +
      "[note]: <C:\\\\survey\\\\_map &amp; key.md>",
  );
  const paragraph = tree.children[0];
  assert.equal(paragraph?.type, "paragraph");
  assert.deepEqual(
    paragraph.children.flatMap((node) => ("url" in node ? [node.url] : [])),
    ["D:\\work\\_survey\\units.js:73", "C:\\_site\\.plot.png", "https://example.invalid/a_b"],
  );
  const definition = tree.children[1];
  assert.equal(definition?.type, "definition");
  assert.equal(definition.url, "C:\\survey\\_map & key.md");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { icons as installed } from "lucide-react";
import { componentName, iconRows, moveRow, searchIcons, type Catalog } from "./search.ts";

const catalog: Catalog & { license: string; version: string } = JSON.parse(
  readFileSync(new URL("./catalog.json", import.meta.url), "utf8"),
);

test("every listed icon exists in the installed Lucide version", () => {
  const names = Object.keys(catalog.keywords);
  assert.ok(names.length > 2000);
  const missing = names.filter((name) => !(componentName(name) in installed));
  assert.deepEqual(missing, [], "Run scripts/icon-catalog.ts after changing lucide-react");
  const listed = new Set(names);
  for (const [title, icons] of catalog.categories) {
    assert.ok(title && icons, "Every category needs a title and icons");
    for (const name of icons.split(" ")) assert.ok(listed.has(name), name);
  }
  const { version } = JSON.parse(
    readFileSync(new URL("../../node_modules/lucide-react/package.json", import.meta.url), "utf8"),
  );
  assert.match(catalog.license, /^ISC License\n\nCopyright .+ Lucide/, "Keep Lucide's notice");
  assert.equal(catalog.version, version, "Run scripts/icon-catalog.ts after changing lucide-react");
});

test("search finds icons by name, former name and meaning", () => {
  const first = (query: string) => searchIcons(catalog, query)[0];
  assert.equal(first("bug"), "bug");
  assert.equal(first(" Git PULL request "), "git-pull-request");
  assert.equal(first("history"), "rotate-ccw-clock");
  assert.ok(searchIcons(catalog, "money").includes("banknote"));
  assert.equal(first("bug off"), "bug-off", "Every word counts");
  assert.deepEqual(searchIcons(catalog, "zzzz"), []);
});

test("arrow keys keep their column across headings and short rows", () => {
  const { rows, icons } = iconRows(
    [
      ["Recent", ["a", "b"]],
      ["Empty", []],
      ["All", ["c", "d", "e", "f"]],
    ],
    3,
  );
  assert.deepEqual(icons, ["a", "b", "c", "d", "e", "f"]);
  assert.deepEqual(
    rows.map((row) => ("title" in row ? row.title : row.start)),
    ["Recent", 0, "All", 2, 5],
  );
  assert.equal(moveRow(rows, 1, 1), 3);
  assert.equal(moveRow(rows, 4, 1), 5, "A short row uses its last icon");
  assert.equal(moveRow(rows, 5, 1), 0, "The last row wraps to the first");
  assert.equal(moveRow(rows, 0, -1), 5, "The first row wraps to the last");
});

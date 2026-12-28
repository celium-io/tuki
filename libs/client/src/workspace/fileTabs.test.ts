import assert from "node:assert/strict";
import { test } from "node:test";
import { closeFile, fileLocation, openFile } from "./fileTabs.ts";

test("file links accept Windows paths, line and column suffixes and Markdown line anchors", () => {
  assert.deepEqual(fileLocation("C:\\work\\app.ts:52:4"), { path: "C:\\work\\app.ts", line: 52 });
  assert.deepEqual(fileLocation("src/main.rs#L21"), { path: "src/main.rs", line: 21 });
  assert.deepEqual(fileLocation("./index.html:7"), { path: "index.html", line: 7 });
  assert.deepEqual(fileLocation("src\\index.ts#L2-L8"), { path: "src/index.ts", line: 2 });
  for (const path of [".", "./", "././"]) assert.deepEqual(fileLocation(path), { path: "" });
  assert.deepEqual(fileLocation("../other"), { path: "../other" });
  assert.deepEqual(fileLocation("notes/2026-12-17.md"), { path: "notes/2026-12-17.md" });
});

test("tabs distinguish folders, update line links in place and preserve them between selections", () => {
  const first = openFile([], "one/index.ts", 12);
  const both = openFile(first, "two/index.ts");
  const updated = openFile(both, "one/index.ts", 94);
  assert.deepEqual(updated, [
    { path: "one/index.ts", line: 94 },
    { path: "two/index.ts", line: undefined },
  ]);
  assert.equal(openFile(updated, "one/index.ts"), updated);
  assert.equal(first[0]?.line, 12);
});

test("closing the active tab selects its right neighbor, then its left, then the folder", () => {
  const tabs = ["a", "b", "c"].map((path) => ({ path }));
  const middle = closeFile(tabs, "b");
  assert.equal(middle.next?.path, "c");
  const last = closeFile(middle.remaining, "c");
  assert.equal(last.next?.path, "a");
  assert.deepEqual(closeFile(last.remaining, "a"), { remaining: [], next: undefined });
});

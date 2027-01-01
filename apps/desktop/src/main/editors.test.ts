import assert from "node:assert/strict";
import { test } from "node:test";
import { editorArgs, openLocalFile } from "./editors.ts";

test("line locations stay one argument on Windows, macOS and Linux", async () => {
  for (const path of [
    "C:\\Demo Space\\notes & tasks.ts",
    "/Users/demo/My Files/item.ts",
    "/home/demo/Project One/guide.ts",
  ]) {
    for (const editor of ["VS Code", "Cursor", "Zed"] as const) {
      assert.deepEqual(editorArgs(editor, path), [path]);
      assert.deepEqual(
        editorArgs(editor, path, 40),
        editor === "Zed" ? [path + ":40"] : ["--goto", path + ":40"],
      );
    }
  }
  for (const input of [
    { path: "../other", action: "reveal" },
    { path: "/demo", action: "unknown" },
    { path: "/demo", action: "Zed", line: -1 },
  ]) {
    let called = false;
    await assert.rejects(
      openLocalFile(
        { root: "/demo", ...input },
        () => {
          called = true;
        },
        async (_, path) => path,
      ),
    );
    assert.equal(called, false);
  }
});

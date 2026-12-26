import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build, type Plugin } from "vite";
import { localFonts, whiteboardAssets } from "./editorAssets.ts";

const editor = new URL("../../node_modules/@excalidraw/excalidraw/dist/", import.meta.url);
const relativeFont = /["'`]\.\/fonts\//;

for (const mode of ["prod", "dev"])
  test(`every ${mode} font of the installed editor loads from this app`, async () => {
    const folder = new URL(mode + "/", editor);
    const chunks = (await readdir(folder)).filter((name) => /^chunk-.*\.js$/.test(name));
    let changed = 0;
    for (const name of chunks) {
      const code = await readFile(new URL(name, folder), "utf8");
      const paths: string[] = [];
      const local = localFonts(code, (path) => {
        paths.push(path);
        return "bundled";
      });
      // An unchanged relative path would fall back to a public CDN.
      assert.doesNotMatch(local ?? code, relativeFont);
      if (!local) continue;
      changed++;
      assert.ok(paths.some((path) => path.includes("/Nunito/")));
      assert.ok(paths.every((path) => !/\/(?:Xiaolai|Liberation)\//.test(path)));
      for (const path of paths) await readFile(new URL(path, folder));
    }
    assert.equal(changed, 1);
  });

const moved = {
  name: "moved-fonts",
  enforce: "pre" as const,
  transform: (code: string, id: string) =>
    /excalidraw[\\/]dist[\\/]prod[\\/]chunk-/.test(id)
      ? code.replaceAll('"./fonts/', '"./moved/')
      : undefined,
};
const bundle = (plugins: Plugin[]) =>
  build({
    configFile: false,
    logLevel: "silent",
    root: fileURLToPath(new URL(".", import.meta.url)),
    plugins: [...plugins, whiteboardAssets()],
    build: {
      write: false,
      minify: true,
      rollupOptions: {
        input: fileURLToPath(new URL("./Editor.tsx", import.meta.url)),
        preserveEntrySignatures: "strict",
      },
      assetsInlineLimit: 0,
    },
  });

test("the built editor has no Mermaid and an editor update cannot restore the CDN silently", async () => {
  const result = await bundle([]);
  assert.ok("output" in result);
  const files = result.output.map((file) => file.fileName);
  const notice = result.output.find(
    (file) => file.type === "chunk" && file.code.includes("Copyright (c) 2020 Excalidraw"),
  );
  assert.ok(notice?.type === "chunk", "the editor must ship its copyright notice");
  assert.match(notice.code, /Permission is hereby granted, free of charge/);
  assert.match(notice.code, /SOFTWARE IS PROVIDED "AS IS"/);
  assert.ok(notice.code.includes("Excalifont: Copyright (c) 2024 by Excalidraw"));
  assert.ok(notice.code.includes("SIL OPEN FONT LICENSE Version 1.1"));
  assert.ok(notice.code.includes("OTHER DEALINGS IN THE FONT SOFTWARE."));
  for (const file of files.filter((name) => name.endsWith(".woff2"))) {
    const family = file.slice(file.lastIndexOf("/") + 1).split("-")[0];
    // Comic Shanns carries its complete MIT license inside each font file.
    if (family !== "ComicShanns") assert.ok(notice.code.includes(family + ":"), file);
  }
  assert.ok(files.some((name) => /Nunito.*\.woff2$/.test(name)));
  assert.deepEqual(
    files.filter((name) => /Xiaolai|Liberation|katex|flowDiagram/i.test(name)),
    [],
  );
  await assert.rejects(bundle([moved]), /whiteboard fonts moved/);
});

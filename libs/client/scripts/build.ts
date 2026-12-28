import { createRequire } from "node:module";
import type { Plugin } from "vite";
import { whiteboardAssets } from "../src/whiteboard/editorAssets.ts";

export { whiteboardAssets };

export function clientPlugins(): Plugin[] {
  // Remark's browser decoder creates an HTML element on import. Use the
  // package's DOM-free implementation so workers decode the same entities.
  const decoder = "decode-named-character-reference";
  const alias = { [decoder]: createRequire(import.meta.url).resolve(decoder) };
  return [whiteboardAssets(), { name: "tuki:markdown", config: () => ({ resolve: { alias } }) }];
}

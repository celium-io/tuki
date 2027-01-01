import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";

export async function expectStoredText(
  block: { type: string; text: string },
  name: string,
  text: string,
) {
  expect(block.type).toBe("text");
  const prefix = "\nAttached file " + JSON.stringify(name) + ": ";
  expect(block.text.startsWith(prefix)).toBe(true);
  const path = block.text.slice(prefix.length).trimEnd();
  expect(await readFile(path, "utf8")).toBe(text);
}

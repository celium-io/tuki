import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Clear once before opening any window. The built index gives every story
// its own file even when the windows finish in a different order.
export async function prepareCoverage(raw = "storybook-coverage/raw") {
  await rm(raw, { recursive: true, force: true });
  await mkdir(raw, { recursive: true });
  return async (index: number, page: Pick<import("@playwright/test").Page, "evaluate">) => {
    const data = await page.evaluate(() => JSON.stringify(Reflect.get(globalThis, "__coverage__")));
    if (!data || data === "{}") throw new Error("No instrumented client modules in story");
    await writeFile(join(raw, index + ".json"), data, { flag: "wx" });
  };
}

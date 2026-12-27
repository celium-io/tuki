import { test } from "node:test";
import assert from "node:assert/strict";
import { browserName } from "./browserName.ts";

test("pairing labels include only known families and the fresh suffix", () => {
  for (const [agent, family] of [
    ["Windows NT 10.0 Chrome/124 Safari/537 Edg/124", "Edge on Windows"],
    ["Linux Android 14 Example Phone Chrome/123", "Chrome on Android"],
    ["iPhone OS 18 FxiOS/14 Safari/604", "Firefox on iOS"],
    ["Macintosh Version/18 Safari/600", "Safari on macOS"],
    ["Unknown/1.2 (Personal device)", "Browser"],
  ] as const) {
    assert.equal(browserName(agent, "73A2"), family + " 73A2");
    assert.equal(browserName(agent, "230F"), family + " 230F");
  }
});

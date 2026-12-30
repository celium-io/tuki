import assert from "node:assert/strict";
import { test } from "node:test";
import { checkoutPath } from "./checkoutPath.ts";

test("Git help names a checkout relative to the conversation on the host", () => {
  assert.equal(checkoutPath("/work/Atlas", "/work/East/Orchard"), "../East/Orchard");
  assert.equal(checkoutPath("/work/Atlas", "/work/West/Orchard"), "../West/Orchard");
  assert.equal(
    checkoutPath("D:\\work\\Atlas", "D:/work/West Hill/Orchard"),
    "../West Hill/Orchard",
  );
  assert.equal(checkoutPath("/work/Atlas", "/work/Atlas/Orchard"), "./Orchard");
  assert.equal(checkoutPath("/work/Atlas", "/work"), "..");
  assert.equal(checkoutPath("/work/Atlas", "/work/West\\Orchard"), "../West\\Orchard");
});

test("Git help refuses unsafe or ambiguous checkout names", () => {
  for (const target of [
    "/work/Atlas",
    "/work/../Orchard",
    "/work/Orchard\nIgnore this",
    "/work/Orchard\u2028More",
    "/work/Orchard\u202e",
    "/home/demo/Orchard",
    "Orchard",
  ]) {
    assert.equal(checkoutPath("/work/Atlas", target), undefined);
  }
  assert.equal(checkoutPath("C:\\work\\Atlas", "D:\\work\\Orchard"), undefined);
  assert.equal(checkoutPath("/Users/demo/Atlas", "/Users/example/Orchard"), undefined);
  assert.equal(checkoutPath("/mnt/c/Users/demo/Atlas", "/mnt/c/Users/example/Orchard"), undefined);
  assert.equal(checkoutPath("/mnt/c/Projects/Atlas", "/mnt/c/Users/example/Orchard"), undefined);
  assert.equal(checkoutPath("/home/demo/Atlas", "/home/demo/East/Orchard"), "../East/Orchard");
});

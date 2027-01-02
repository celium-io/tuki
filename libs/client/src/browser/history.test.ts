import assert from "node:assert/strict";
import test from "node:test";
import { recent, record } from "./history.ts";

test("visits are distinct, recent and bounded independently of closed tabs", () => {
  const data = recent(undefined, 0);
  for (let i = 0; i < 505; i++) {
    const entry = { url: "https://example.org/" + i, id: String(i), time: i };
    record(data, entry, false);
    record(data, entry, true);
  }
  record(data, { url: "https://example.org/70", id: "new", time: 505 }, false);
  assert.equal(data.visits.length, 500);
  assert.equal(data.visits[0]?.id, "new");
  assert.equal(data.visits.filter((item) => item.url.endsWith("/70")).length, 1);
  assert.equal(data.closed.length, 20);
  assert.equal(data.closed[0]?.id, "504");
  assert.deepEqual(recent(data, 30 * 86400000 + 505), { visits: [], closed: [] });
});

test("corrupt addresses and credentials cannot become suggestions or reopen targets", () => {
  const entries = [
    null,
    ...[
      "https://example.org/path",
      "https://user@example.org/",
      "file:///example",
      "https://example.org/?code=sample",
      "https://example.org/#fragment",
    ].map((url) => ({ url, id: "a", time: 5 })),
  ];
  const data = recent({ visits: entries, closed: entries }, 10);
  assert.deepEqual(data.visits, [entries[1]]);
  assert.deepEqual(data.closed, data.visits);
});

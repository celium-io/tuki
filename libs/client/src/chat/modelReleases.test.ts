import assert from "node:assert/strict";
import { test } from "node:test";
import { modelDate, refreshModelReleases, useModelReleases } from "./modelReleases.ts";

test("the viewer stores only release metadata and never guesses between model aliases", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const original = useModelReleases.getState();
  t.after(() => {
    useModelReleases.setState(original, true);
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  let saved = "corrupt";
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => saved,
      setItem: (_key: string, value: string) => (saved = value),
    },
  });
  const releases = [
    { id: "north/fern", name: "Fern", release_date: "2025-12-20" },
    { id: "south/fern", name: "Fern", release_date: "2026-03" },
    { id: "north/river", name: "River 3.0", release_date: "2024-02-29" },
  ];
  const catalog = Object.fromEntries(
    releases.map((row) => [row.id, { ...row, last_updated: "2027-01-01", description: "unused" }]),
  );
  const request = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      ...catalog,
      "south/lake": { id: "south/lake", name: "Lake", release_date: "2025-02-29" },
      "north/fake": { id: "north/fern", name: "Mismatch", release_date: "2025-05" },
    }),
  );
  await Promise.all([refreshModelReleases(), refreshModelReleases()]);
  assert.equal(request.mock.callCount(), 1);
  const [url, init] = request.mock.calls[0]!.arguments;
  assert.equal(url, "https://models.dev/models.json");
  assert.equal(init?.credentials, "omit");
  assert.equal(init?.referrerPolicy, "no-referrer");
  assert.equal(init?.redirect, "error");
  assert.deepEqual(JSON.parse(saved).models, releases);

  const { dates } = useModelReleases.getState();
  assert.equal(modelDate(dates, "north/fern", "River 3.0"), "2025-12-20");
  assert.equal(modelDate(dates, "south/fern", "Fern"), "2026-03");
  assert.equal(modelDate(dates, "fern", "Fern"), "");
  assert.equal(modelDate(dates, "local", "Fern"), "");
  assert.equal(modelDate(dates, "river", "Other"), "2024-02-29");
  assert.equal(modelDate(dates, "local", "RIVER 3.0"), "2024-02-29");
  assert.equal(modelDate(dates, "local", "River 3.0 Preview"), "");

  // Reopen from disk, then get an unusable response after the snapshot expires.
  useModelReleases.setState(original, true);
  await refreshModelReleases();
  assert.equal(request.mock.callCount(), 1);
  assert.deepEqual(useModelReleases.getState().dates, dates);
  saved = JSON.stringify({ updatedAt: 1, models: releases });
  const before = saved;
  useModelReleases.setState(original, true);
  request.mock.mockImplementation(async () => Response.json({ error: "temporarily unavailable" }));
  await refreshModelReleases();
  await refreshModelReleases();
  assert.equal(request.mock.callCount(), 2);
  assert.equal(saved, before);
  assert.deepEqual(useModelReleases.getState().dates, dates);

  // Recover on a later open and use the new release without reloading.
  let now = useModelReleases.getState().refreshAfter;
  t.mock.method(Date, "now", () => now);
  request.mock.mockImplementation(async () =>
    Response.json({
      "south/lake": { id: "south/lake", name: "Lake", release_date: "2026-06" },
    }),
  );
  await refreshModelReleases();
  assert.equal(modelDate(useModelReleases.getState().dates, "lake", "Lake"), "2026-06");
  assert.equal(JSON.parse(saved).updatedAt, now);

  // Older storage must not roll back a successful in-memory update after a write failure.
  t.mock.method(localStorage, "setItem", () => {
    throw new Error("Quota exceeded");
  });
  now += 86_400_000;
  request.mock.mockImplementation(async () => Response.json(catalog));
  await refreshModelReleases();
  assert.deepEqual(useModelReleases.getState().dates, dates);
  now += 86_400_000;
  request.mock.mockImplementation(async () => {
    throw new Error("Offline");
  });
  await refreshModelReleases();
  assert.equal(request.mock.callCount(), 5);
  assert.deepEqual(useModelReleases.getState().dates, dates);
});

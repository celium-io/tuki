import assert from "node:assert/strict";
import test from "node:test";
import { settingsPages, settingsPage, settingsPaths } from "./settingsPages.ts";

test("settings links only navigate to named pages", () => {
  for (const [page, label] of Object.entries(settingsPages)) {
    assert.equal(settingsPage("#settings/" + page), page);
    assert.deepEqual(
      Array.from(settingsPaths("Settings → " + label), (path) => path.page),
      [page],
    );
  }
  for (const url of [
    "#settings",
    "https://example.com/#settings/providers",
    "#settings/../providers",
    "#settings/providers?enable=1",
    "#settings/reset",
    "#settings/toString",
    "#settings/__proto__",
    "#settings/permissions#grant",
  ]) {
    assert.equal(settingsPage(url), undefined);
  }
});

test("saved replies can contain several previous menu names", () => {
  const message =
    "Settings -> Providers, Settings > Agent Providers and Settings → Agent access. Settings > Unknown. Settings → New threads. Settings → Default model";
  const paths = [...settingsPaths(message)];
  assert.deepEqual(
    paths.map((path) => path.page),
    ["providers", "providers", "permissions", "threads", "threads"],
  );
  for (const path of paths)
    assert.equal(message.slice(path.index, path.index + path.text.length), path.text);
});

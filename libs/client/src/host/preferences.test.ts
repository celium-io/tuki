import assert from "node:assert/strict";
import { test } from "node:test";
import type { Preferences } from "../platform/preferences.ts";
import { createPreferences } from "./preferences.ts";

test("standalone reset clears settings and model overrides but keeps saved content", () => {
  const prefs = createPreferences(
    () => undefined,
    () => assert.fail(),
  );
  const saved: Partial<Preferences> = {
    projectTitles: { garden: "Orchard" },
    customThemes: { moss: { appearance: "dark", colors: { accent: "#088844" } } },
    pinnedPhrases: [
      {
        id: "pin",
        revision: "1",
        content: { slot: 1, text: "Review", icon: "star", color: "red" },
      },
    ],
  };
  prefs.setState({ ...saved, theme: "moss", fontSize: 20, labHome: true });
  prefs.getState().setProjectProvider("garden", "codex", "example");
  prefs.getState().reset();
  const state = prefs.getState();
  assert.equal(state.theme, "tuki");
  assert.equal(state.fontSize, 14);
  assert.equal(state.labHome, false);
  assert.deepEqual(state.overrides, {});
  assert.deepEqual(state.modelOverrides, {});
  assert.deepEqual(state.projectTitles, saved.projectTitles);
  assert.deepEqual(state.customThemes, saved.customThemes);
  assert.deepEqual(state.pinnedPhrases, saved.pinnedPhrases);
});

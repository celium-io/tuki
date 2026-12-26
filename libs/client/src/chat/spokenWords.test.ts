import { test } from "node:test";
import assert from "node:assert/strict";
import type { Entry } from "../model/model.ts";
import { namesIn, spellNames, spokenWords } from "./spokenWords.ts";

const words = ["Zustand", "useEffect", "sherpa-onnx", "pnpm", "Noa", "iPhone", "EA", "YA", "נועה"];
const names = ["live-preview.ts", "storybook.ts", "package.json"];

test("names keep the spelling the user gave them", () => {
  const cases = {
    "Use zustand instead of redux.": "Use Zustand instead of redux.",
    "Rename use effect, then push.": "Rename useEffect, then push.",
    "Check the Sherpa Onnx notices.": "Check the sherpa-onnx notices.",
    "Update PNPM, then P N P M.": "Update pnpm, then pnpm.",
    "תשאל את נועה": "תשאל את נועה",
    "Move it to live preview dot ts": "Move it to live-preview.ts",
    "Move it to Live Preview.ts now": "Move it to live-preview.ts now",
    "Open story book dot t s": "Open storybook.ts",
    "Edit package dot json and package.JSON": "Edit package.json and package.json",
  };
  for (const [said, written] of Object.entries(cases))
    assert.equal(spellNames(said, words, names), written);
});

test("ordinary sentences stay as they were spoken", () => {
  for (const said of [
    "There is no a priori reason.",
    "I phone him every day.",
    "O pão e a manteiga. Il y a un bug.",
    "Show a live preview of the package. Json comes later.",
    "What is the use? Effect or cause?",
    "Connect the dots, dash by dash.",
    "",
  ])
    assert.equal(
      spellNames(said, words, names),
      said,
      "a name from the chat must not join ordinary words",
    );
  assert.equal(spellNames("Live preview", [], []), "Live preview");
});

test("the chat offers file names, newest first", () => {
  const entry = (type: "agent" | "user", text: string) =>
    ({ type, text, position: 0, time: 0, threadId: "one" }) as Entry;
  const found = namesIn([
    entry("agent", "Changed `apps/desktop/src/main/recorder.ts` and `setwords`."),
    entry("user", "Now call openRecorder from index.ts. Thanks.\nSee vite.config.ts"),
    // Code and emphasis can spell everyday words. "Is it not my name?"
    entry("agent", "It is _not_ `__name__`, `setUp` or `logIn`."),
    entry("agent", "`setWords` lives in **dictation.ts**, version 1.2.3, see e.g. the guide."),
  ]);
  assert.deepEqual(found, ["dictation.ts", "index.ts", "vite.config.ts", "recorder.ts"]);
});

test("a chat full of long text is read at once", () => {
  const entry = { type: "agent", text: "_".repeat(20000), position: 0, time: 0, threadId: "one" };
  const started = performance.now();
  namesIn(Array.from({ length: 40 }, () => entry as Entry));
  assert.ok(performance.now() - started < 500);
});

test("the word list skips blanks and repeats", () => {
  assert.deepEqual(spokenWords(" Noa \n\nZustand, Noa,"), ["Noa", "Zustand"]);
  assert.equal(
    spokenWords("a\n".repeat(3) + Array.from({ length: 300 }, (_, i) => i).join()).length,
    100,
  );
});

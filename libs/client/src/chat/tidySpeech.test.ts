import { test } from "node:test";
import assert from "node:assert/strict";
import { tidySpeech } from "./tidySpeech.ts";

test("hesitations and stumbles leave the message", () => {
  const cases = {
    "Um, restart the server.": "Restart the server.",
    "Please, uh, check the the tests": "Please, check the tests",
    "I I think it is, um, fine.": "I think it is, fine.",
    "When you fix it, uh, it should pass": "When you fix it, it should pass",
    "Done. Um, now merge it.": "Done. Now merge it.",
    "Add the route, uh.": "Add the route.",
    "Fix the bug uh.": "Fix the bug.",
    "The the uh cache is, uh, um, stale uh": "The cache is, stale",
    "Uhh... hmm. Open the file": "Open the file",
    "Uh, iPhone builds fail. uh, retry": "iPhone builds fail. retry",
    "First line\nuh, second line": "First line\nsecond line",
    "אה, תבדוק של של הבדיקות, אממ, עכשיו": "תבדוק של הבדיקות, עכשיו",
    "Um, is it. Uh...": "Is it.",
    '"Um, tell the team," I said (uh, maybe)': '"Tell the team," I said (maybe)',
    "So we should, um, ship it": "So we should, ship it",
    "Uh...": "",
  };
  for (const [said, tidy] of Object.entries(cases)) assert.equal(tidySpeech(said), tidy);
});

test("words that carry meaning stay", () => {
  for (const said of [
    "It was very very slow and I know that that failed.",
    "When you fix it, it should pass.",
    "If you can, can you run the tests?",
    "Turn it on on the server.",
    "What it is is a cache bug.",
    "Ignore dist, .env and .cache.",
    "Train the HMM on this data and update the ERM module.",
    "Open uh.ts and src/um, then the um-list.",
    "Uh-huh, that works for the umbrella.",
    "Uh huh, do it. Uh oh, it broke.",
    "Wait - uh - what. Uh: this works.",
    "Take vitamin A a day after.",
    "Play the song by Umm Kulthum. Umm Qasr is a port.",
    "Tout ce qu'il y a a disparu.",
    "De la a a la z.",
    "Vai de a a z.",
    "Nutze IT, um zu testen.",
    "Um commit to main, please.",
    "Tenho um, you know.",
    'עדכן את אה"ק',
    "Wir treffen uns um acht Uhr, was was kostet.",
    "Es geht um die IT und um the build.",
    "Kümmere dich um, und um das.",
    "Quero um café e um bolo.",
    "Preciso de um proof of concept.",
    "Um, dois. Eu quero um, e ela quer um.",
    "Do it to total the sum.",
    "אם תתקן את זה, זה יעבוד.",
    "לאט לאט, אם זה עובד",
    "Keep this\nas two lines",
  ])
    assert.equal(tidySpeech(said), said, "tidying must not drop a real word");
});

test("a long recording is tidied at once", () => {
  const started = performance.now();
  tidySpeech("uh, ".repeat(5000) + "the ".repeat(5000) + ", ".repeat(5000));
  assert.ok(performance.now() - started < 500);
});

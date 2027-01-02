import assert from "node:assert/strict";
import { test } from "node:test";
import type { HostStatus } from "@tuki/protocol";
import { linkedAlert, patchHosts } from "./linkedHosts.ts";

function directory(
  waiting: boolean,
  busy: boolean,
  status: HostStatus = "connected",
  control = "first",
  snoozed = false,
  quietCompletion = false,
) {
  return patchHosts(undefined, {
    linked: {
      desk: {
        origin: "https://desk.example",
        status,
        control,
        projects: [{ primary: true, id: "t", root: "/trails", name: "Trails", snoozed }],
        threads: {
          job: {
            workspace: "/trails",
            provider: "agent",
            title: "Survey",
            updated: 1,
            sideChat: false,
            pinned: false,
            archived: false,
            unread: false,
            busy,
            waiting,
            quietCompletion,
          },
        },
      },
    },
  });
}
test("only live changes on visible hosts notify this viewer", () => {
  const hidden = new Set<string>();
  const running = directory(false, true);
  const pending = directory(true, true);
  const done = directory(false, false);
  assert.deepEqual(linkedAlert(running, pending, hidden, "attention"), {
    host: "desk",
    thread: "job",
    waiting: true,
  });
  assert.deepEqual(linkedAlert(running, done, hidden, "all"), {
    host: "desk",
    thread: "job",
    waiting: false,
  });
  assert.equal(
    linkedAlert(running, directory(false, false, "connected", "first", true), hidden, "all"),
    undefined,
  );
  assert.deepEqual(
    linkedAlert(running, directory(true, true, "connected", "first", true), hidden, "attention"),
    { host: "desk", thread: "job", waiting: true },
  );
  // The linked directory may batch a quiet completion and a manual wake together.
  const alreadyAwake = directory(false, false, "connected", "first", false, true);
  assert.equal(linkedAlert(running, alreadyAwake, hidden, "all"), undefined);
  assert.equal(linkedAlert(running, done, hidden, "attention"), undefined);
  assert.equal(linkedAlert(running, pending, hidden, "off"), undefined);
  assert.equal(linkedAlert(undefined, pending, hidden, "all"), undefined);
  assert.equal(linkedAlert(pending, pending, hidden, "all"), undefined);
  assert.equal(linkedAlert(directory(false, true, "offline"), pending, hidden, "all"), undefined);
  assert.equal(
    linkedAlert(directory(false, true, "connected", "old"), pending, hidden, "all"),
    undefined,
  );
  hidden.add("desk");
  assert.equal(linkedAlert(running, pending, hidden, "all"), undefined);
});

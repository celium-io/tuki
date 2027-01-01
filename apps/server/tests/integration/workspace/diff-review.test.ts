import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appPeer } from "@tuki/testing/paths";
import {
  connect,
  primary,
  restartAfter,
  useServer,
} from "@tuki/testing/workspace-rpc";

useServer();

test("two isolated reviewers report only selected lines and save to a side chat", async (t) => {
  const hold = mkdtempSync(join(tmpdir(), "tuki-review-"));
  process.env.TUKI_TEST_APP_COMMAND = JSON.stringify([
    process.execPath,
    appPeer,
    "--hold-review",
    hold,
  ]);
  t.after(() => {
    delete process.env.TUKI_TEST_APP_COMMAND;
  });
  await restartAfter(0);
  const initial = primary.views[0];
  const threadId = initial.selected;
  const project = initial.threads[threadId]!.workspace;
  const models = await primary.request({ type: "diffReviewers" });
  assert.deepEqual(Object.keys(models), ["Test assistant", "Test reviewer"]);
  const destination = await primary.request({
    type: "newSideChat",
    parentId: threadId,
    draft: "",
    command: null,
  });
  const input = {
    type: "reviewDiff",
    threadId,
    destination,
    project,
    reviewer: "Test assistant",
    model: "Standard",
    instructions: "Check the route",
    lines: [
      {
        file: "routes.ts",
        revision: "working",
        line: 7,
        side: "added" as const,
        text: "return routes[0];",
      },
    ],
  } as const;
  const request = { ...input, lines: [...input.lines] };
  await assert.rejects(
    primary.request({ ...request, project: project + "-other" }),
    /project changed/,
  );
  await assert.rejects(
    primary.request({ ...request, model: "other" }),
    /verified/,
  );
  await assert.rejects(primary.request({ ...request, lines: [] }), /verify/);
  await assert.rejects(
    primary.requestRaw({
      ...request,
      lines: [{ ...input.lines[0], line: "7" }],
    }),
    /Invalid/,
  );
  for (const reviewer of Object.keys(models)) {
    const pending = primary.request({ ...request, reviewer });
    const [findings] = await Promise.all([
      pending,
      reviewer === "Test assistant" &&
        assert
          .rejects(
            primary.request({
              type: "suggestGit",
              threadId,
              revision: "staged",
              kind: "commit",
            }),
            /Wait for the current comparison or review/,
          )
          .finally(() => rmdirSync(hold)),
    ]);
    assert.deepEqual(findings, [
      {
        file: "routes.ts",
        revision: "working",
        line: 7,
        side: "added",
        severity: "high",
        finding: reviewer + " found a missing check.",
      },
    ]);
  }
  await restartAfter(0);
  const saved = await connect(destination);
  const transcript = JSON.stringify(saved.views[0]);
  for (const reviewer of Object.keys(models))
    assert.ok(transcript.includes(reviewer + " found a missing check."));
  assert.equal(
    (await connect(threadId)).views[0].threads[threadId]!.draft,
    initial.threads[threadId]!.draft,
  );
});

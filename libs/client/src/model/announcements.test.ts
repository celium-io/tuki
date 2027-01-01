import { test } from "node:test";
import assert from "node:assert/strict";
import type { Conversation } from "./state.ts";
import type { Entry } from "./model.ts";
import { announcement, announcementText, statusText } from "./announcements.ts";
import { accepts, defaultOptions } from "../preferences/notificationOptions.ts";

const entry = (position: number, type: string, text: string) =>
  ({ position, type, text, threadId: "a" }) as Entry;
const reply = (text: string) =>
  ({
    status: "working",
    permissions: [],
    entries: [entry(1, "agent", "Old"), entry(2, "user", "Question"), entry(3, "agent", text)],
  }) as unknown as Conversation;
const part = { selected: "a" };
const done = { threadId: "a", lastPosition: 5, id: "turn", kind: "completed" } as const;

test("only a fresh completed turn announces its whole reply, once", () => {
  const first = reply("Par");
  const last = { ...reply("Part one"), status: "ready" as const };
  last.entries.push(entry(4, "thought", "Private"), entry(5, "agent", "Part two"));
  last.entries.push(entry(6, "user", "Next"), entry(7, "agent", "Half a message"));
  for (const level of ["status", "messages", "all"]) {
    assert.equal(announcement(undefined, last, part, [done], level), undefined);
    assert.equal(announcement(first, reply("Part"), part, undefined, level), undefined);
    assert.equal(
      announcement(first, last, part, [done], level)?.text,
      level === "status" ? "Done" : "Part one\nPart two\nDone",
    );
    assert.equal(announcement(last, last, part, undefined, level), undefined);
    assert.equal(
      announcement(first, last, part, [{ ...done, kind: "failure" }], level)?.text,
      "Turn failed",
    );
    assert.equal(announcement(first, last, part, [{ ...done, threadId: "b" }], level), undefined);
  }
});

test("each approval prompts once and only the latest action accompanies a completed reply", () => {
  const before = reply("Ready");
  const approval = reply("Ready");
  approval.permissions.push({
    type: "permission",
    requestId: "review",
    title: "Review file",
    detail: "routes.md",
    options: [],
  });
  const question = reply("Ready");
  question.permissions.push({
    type: "question",
    requestId: "route",
    message: "Which route?",
    schema: null,
    url: null,
  });
  assert.equal(statusText(approval), "Waiting for approval");
  for (const level of ["status", "messages", "all"]) {
    const thinking = announcement({ ...before, status: "ready" }, before, part, undefined, level)!;
    const prompt = announcement(before, approval, part, undefined, level)!;
    const action = "Approval needed. Choose an option.";
    assert.equal(announcementText([thinking, prompt]), action);
    assert.equal(announcement(approval, approval, part, undefined, level), undefined);
    const next = { ...approval, permissions: [{ ...approval.permissions[0]!, requestId: "next" }] };
    assert.equal(announcement(approval, next, part, undefined, level)?.status, action);
    const idle = announcement(approval, { ...before, status: "ready" }, part, undefined, level)!;
    assert.equal(announcementText([prompt, idle]), "");
    assert.equal(
      announcementText([
        announcement(before, approval, part, [{ ...done, lastPosition: 3 }], level)!,
      ]),
      (level === "status" ? "Done" : "Ready\nDone") + "\n" + action,
    );
    assert.equal(
      announcementText([prompt, announcement(approval, question, part, undefined, level)!]),
      "Waiting for your answer",
    );
  }
});

test("Everything reports a tool transition once and skips paged history", () => {
  const before = reply("Start");
  const after = reply("Start");
  const tool = { position: 4, type: "tool", status: "completed", title: "Read report" } as Entry;
  after.entries.push(tool);
  const change = { selected: "a", entries: { length: 4, changed: [[3, tool] as [number, Entry]] } };
  assert.equal(
    announcement(before, after, change, undefined, "all")?.text,
    "Tool completed. Read report",
  );
  assert.equal(announcement(before, after, change, undefined, "messages"), undefined);
  assert.equal(announcement(after, after, change, undefined, "all"), undefined);
  assert.equal(
    announcement({ ...before, historyStart: 100 }, after, change, undefined, "all"),
    undefined,
  );
});

test("existing event choices survive and side chats respect the selected categories", () => {
  const options = defaultOptions("attention", "private");
  assert.equal(accepts(options, "failure"), false);
  assert.equal(accepts(options, "completed"), false);
  assert.equal(accepts(options, "question", true), false);
  assert.equal(accepts({ ...options, sideChats: true }, "approval", true), true);
  assert.equal(accepts({ ...options, sideChats: true, questions: false }, "question", true), false);
  assert.equal(accepts(defaultOptions("all", "private"), "completed"), true);
  assert.equal(accepts(defaultOptions("off", "private"), "failure"), true);
});

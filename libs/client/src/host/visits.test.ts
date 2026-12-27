import assert from "node:assert/strict";
import { test } from "node:test";
import type { Thread } from "../model/model";
import type { Conversation, State } from "../model/state";
import { createHost, localHost } from "./host.ts";
import { visits } from "./visits.ts";

const chat: Conversation = {
  entries: [],
  permissions: [],
  options: [],
  commands: [],
  queue: [],
  images: [],
  paused: false,
  status: "idle",
  browserAccess: false,
};
const thread = (id: string): Thread => ({
  id,
  title: id,
  workspace: "/trails",
  provider: "codex",
  updated: 1,
  draft: "",
});
function view(selected: string, threads: Record<string, Thread>): State {
  return { ...localHost.chats.getInitialState(), selected, threads, chats: { [selected]: chat } };
}
const host = () => createHost("studio", () => localHost.platform);

test("visits stay with a host even when two connections share IDs", () => {
  const first = host();
  const second = host();
  const threads = { a: thread("a"), b: thread("b"), c: thread("c") };
  const b = view("b", threads);
  visits(first).visit(view("a", threads));
  visits(first).visit(b);
  visits(second).visit(view("c", threads));
  visits(second).visit(b);
  threads.c.updated = 100;
  threads.c.busy = true;
  assert.deepEqual(visits(first).choices(b), ["a"]);
  assert.deepEqual(visits(second).choices(b), ["c"]);
  assert.deepEqual(visits(host()).choices(b), []);
});

test("only the last ten distinct visits count and the current view determines access", () => {
  const { visit, choices } = visits(host());
  const threads: Record<string, Thread> = {};
  for (let i = 0; i < 12; i++) {
    const id = String(i);
    threads[id] = thread(id);
    visit(view(id, threads));
  }
  const current = view("7", threads);
  visit(current);
  visit(current);
  visit({ ...view("4", threads), disconnected: true });
  visit({ ...view("5", threads), chats: {} });
  assert.deepEqual(choices(current), ["11", "10", "9", "8", "6", "5", "4", "3", "2"]);
  delete threads["11"];
  threads["10"]!.archived = true;
  threads["9"]!.transient = true;
  threads["8"]!.sideChat = true;
  assert.deepEqual(choices(current), ["6", "5", "4", "3", "2"]);
});

test("an automatic replacement after archive or deletion is not a visit", () => {
  for (const removed of ["archive", "delete"]) {
    const { visit, choices, navigating } = visits(host());
    const threads: Record<string, Thread> = {
      a: thread("a"),
      b: thread("b"),
      c: thread("c"),
      d: thread("d"),
    };
    for (const id of ["d", "a", "b"]) visit(view(id, threads));
    // Neither a click on the current row nor a rejected selection changes the view.
    navigating(removed === "archive" ? "b" : "denied");
    if (removed === "archive") threads.b!.archived = true;
    else delete threads.b;
    visit(view("c", threads));
    const a = view("a", threads);
    navigating("a");
    visit(a);
    assert.deepEqual(choices(a), ["d"]);
    navigating("c");
    visit(view("c", threads));
    navigating("a");
    visit(a);
    assert.deepEqual(choices(a), ["c", "d"]);
  }
});

test("a draft saved as the next thread opens remains reachable", () => {
  const { visit, choices, navigating } = visits(host());
  const draft = { ...thread("a"), transient: true };
  visit(view("a", { a: draft }));
  navigating("b");
  const next = view("b", { a: thread("a"), b: thread("b") });
  visit(next);
  assert.deepEqual(choices(next), ["a"]);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { createHost } from "../host/host.ts";
import type { Platform } from "../platform/platform.ts";
import {
  closeFile,
  fileLocation,
  openFile,
  saveFiles,
  restoreFiles,
  fileSessions,
} from "./fileTabs.ts";

test("file restoration trusts only relative locations and survives unavailable storage", (t) => {
  const host = createHost("", () => ({ panelStorage: "session" }) as Platform);
  const data = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "sessionStorage", previous);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key),
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    },
  });
  const active = "notes/spring.txt";
  const state = {
    tabs: [{ path: active }, { path: "../private" }, { path: "https://example.org" }],
    active,
    folder: "notes",
    filter: "unpublished",
    positions: new Map([[active, 120]]),
  };
  saveFiles(host, "garden", state);
  const key = "tuki.files.garden";
  assert.deepEqual(JSON.parse(data.get(key)!), {
    folder: "notes",
    active,
    tabs: [{ path: active, top: 120 }],
  });
  fileSessions(host).clear();
  assert.equal(restoreFiles(host, "orchard"), undefined);
  assert.equal(restoreFiles(host, "garden")?.positions.get(active), 120);
  for (const path of ["../private", "/etc", "c:/folder", "a\\b", "a//b", "a/./b"]) {
    data.set(key, JSON.stringify({ folder: "", active: path, tabs: [{ path }] }));
    assert.equal(restoreFiles(host, "garden"), undefined);
  }
  data.set(key, "{");
  assert.equal(restoreFiles(host, "garden"), undefined);
  Object.defineProperty(globalThis, "sessionStorage", {
    get() {
      throw Error("disabled");
    },
  });
  saveFiles(host, "garden", state);
  assert.equal(restoreFiles(host, "garden"), state);
  fileSessions(host).clear();
  assert.equal(restoreFiles(host, "garden"), undefined);
});

test("file links accept Windows paths, line and column suffixes and Markdown line anchors", () => {
  assert.deepEqual(fileLocation("C:\\work\\app.ts:52:4"), { path: "C:\\work\\app.ts", line: 52 });
  assert.deepEqual(fileLocation("src/main.rs#L21"), { path: "src/main.rs", line: 21 });
  assert.deepEqual(fileLocation("./index.html:7"), { path: "index.html", line: 7 });
  assert.deepEqual(fileLocation("src\\index.ts#L2-L8"), { path: "src/index.ts", line: 2 });
  for (const path of [".", "./", "././"]) assert.deepEqual(fileLocation(path), { path: "" });
  assert.deepEqual(fileLocation("../other"), { path: "../other" });
  assert.deepEqual(fileLocation("notes/2026-12-17.md"), { path: "notes/2026-12-17.md" });
});

test("tabs distinguish folders, update line links in place and preserve them between selections", () => {
  const first = openFile([], "one/index.ts", 12);
  const both = openFile(first, "two/index.ts");
  const updated = openFile(both, "one/index.ts", 94);
  assert.deepEqual(updated, [
    { path: "one/index.ts", line: 94 },
    { path: "two/index.ts", line: undefined },
  ]);
  assert.equal(openFile(updated, "one/index.ts"), updated);
  assert.equal(first[0]?.line, 12);
});

test("closing the active tab selects its right neighbor, then its left, then the folder", () => {
  const tabs = ["a", "b", "c"].map((path) => ({ path }));
  const middle = closeFile(tabs, "b");
  assert.equal(middle.next?.path, "c");
  const last = closeFile(middle.remaining, "c");
  assert.equal(last.next?.path, "a");
  assert.deepEqual(closeFile(last.remaining, "a"), { remaining: [], next: undefined });
});

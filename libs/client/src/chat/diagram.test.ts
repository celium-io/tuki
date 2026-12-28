import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { observeDiagram } from "./diagram.ts";

test("only visible diagrams reach a worker and cancelled rows cannot publish", async (t) => {
  const starts: string[] = [];
  const results: (string | null)[] = [];
  const observers: ((visible: boolean) => void)[] = [];
  const workers: Renderer[] = [];
  class Renderer {
    onmessage?: (event: { data: string }) => void;
    terminated = false;
    postMessage({ source }: { source: string }) {
      starts.push(source);
      workers.push(this);
    }
    terminate() {
      this.terminated = true;
    }
  }
  class Observer {
    constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
      observers.push((visible) => notify([{ isIntersecting: visible }]));
    }
    observe() {}
    disconnect() {}
  }
  const globals = { window: globalThis, Worker: Renderer, IntersectionObserver: Observer };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const host = {} as Parameters<typeof observeDiagram>[1];
  const watch = (source: string) =>
    observeDiagram({} as HTMLElement, host, source, "dark", (url) => results.push(url));
  watch("x".repeat(16385));
  assert.deepEqual(results, [null]);
  const leave = watch("first");
  const close = watch("second");
  observers[0]!(false);
  await setImmediate();
  assert.deepEqual(starts, [], "hidden rows must not start the renderer");
  observers[0]!(true);
  observers[1]!(true);
  await setImmediate();
  assert.deepEqual(starts, ["first"]);
  leave?.();
  assert.ok(workers[0]!.terminated);
  workers[0]!.onmessage?.({ data: "stale" });
  await setImmediate();
  assert.deepEqual(starts, ["first", "second"]);
  workers[1]!.onmessage?.({ data: "image" });
  await setImmediate();
  close?.();
  assert.deepEqual(results, [null, "image"]);
  watch("second");
  assert.deepEqual(results, [null, "image", "image"]);
  assert.equal(workers.length, 2);
});

import type { Host } from "../host/host";

// A transcript can mount many diagrams together. Run one isolated job at a
// time and drop work scrolled out of view before it starts.
let pending = Promise.resolve();
const cache = new WeakMap<Host, Map<string, string | null>>();

function render(source: string, theme: string, signal: AbortSignal) {
  return new Promise<string | null>((resolve) => {
    let worker: Worker | undefined;
    const timeout = window.setTimeout(() => finish(), 5000);
    function finish(url?: string) {
      window.clearTimeout(timeout);
      worker?.terminate();
      resolve(url ?? null);
    }
    try {
      worker = new Worker(new URL("./diagram.worker.ts", import.meta.url), { type: "module" });
      signal.addEventListener("abort", () => finish(), { once: true });
      worker.onmessage = ({ data }) => finish(data);
      worker.onerror = () => finish();
      worker.postMessage({ source, theme });
    } catch {
      finish();
    }
  });
}

export function observeDiagram(
  element: HTMLElement,
  host: Host,
  source: string,
  theme: string,
  display: (url: string | null) => void,
) {
  if (source.length > 16384) {
    display(null);
    return;
  }
  const key = theme + "\n" + source;
  const images = cache.get(host) ?? new Map<string, string | null>();
  cache.set(host, images);
  const cached = images.get(key);
  if (cached !== undefined) {
    display(cached);
    return;
  }
  let job: AbortController | undefined;
  const observer = new IntersectionObserver((entries) => {
    if (!entries.at(-1)?.isIntersecting) {
      job?.abort();
      job = undefined;
      return;
    }
    if (job) return;
    job = new AbortController();
    const { signal } = job;
    pending = pending.then(async () => {
      if (signal.aborted) return;
      const hit = images.get(key);
      const url = hit === undefined ? await render(source, theme, signal) : hit;
      if (signal.aborted) return;
      observer.disconnect();
      // Retain only small previews for virtual rows that remount.
      if (hit === undefined && (!url || url.length <= 256_000)) {
        if (images.size >= 16) images.delete(images.keys().next().value!);
        images.set(key, url);
      }
      display(url);
    });
  });
  observer.observe(element);
  return () => {
    job?.abort();
    observer.disconnect();
  };
}

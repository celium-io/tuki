import { activity, type ActivitySource } from "@tuki/client/core/activity";

// Widgets and the Live Activity drop their counts after a minute.
const renewal = 25000;

// Keeps them current while the phone app is open.
export function statusUpdates(
  publish: (counts: string) => Promise<void>,
  threads: () => Record<string, ActivitySource> | undefined,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = "";
  let sent = 0;
  function update() {
    clearTimeout(timer);
    timer = undefined;
    const current = threads();
    if (!current) return;
    const { recent: _, ...counts } = activity(current);
    const next = JSON.stringify(counts);
    if (next !== last || Date.now() - sent >= renewal) {
      last = next;
      sent = Date.now();
      void publish(JSON.stringify({ ...counts, updatedAt: sent })).catch(() => {});
    }
    timer = setTimeout(update, renewal);
  }
  return {
    update,
    stop() {
      clearTimeout(timer);
      timer = undefined;
      last = "";
    },
  };
}

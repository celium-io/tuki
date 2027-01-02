import { activityCounts, type ActivitySource } from "@tuki/client/core/activity";

// Widgets and the Live Activity drop their counts after a minute.
const renewal = 25000;

// Keeps them current while the phone app is open.
export function statusUpdates(
  publish: (counts: string) => Promise<void>,
  threads: () => Record<string, ActivitySource> | undefined,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: { counts: string; updatedAt: number } | undefined;
  function update() {
    clearTimeout(timer);
    timer = undefined;
    const current = threads();
    if (!current) return;
    const counts = activityCounts(current);
    const next = JSON.stringify(counts);
    if (next !== last?.counts || Date.now() - last.updatedAt >= renewal) {
      const attempt = (last = { counts: next, updatedAt: Date.now() });
      void publish(JSON.stringify({ ...counts, updatedAt: attempt.updatedAt })).catch(() => {
        if (last === attempt) last = undefined;
      });
    }
    timer = setTimeout(update, renewal);
  }
  return {
    update,
    stop() {
      clearTimeout(timer);
      timer = undefined;
      last = undefined;
    },
  };
}

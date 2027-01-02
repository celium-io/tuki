import type { HomePlacement, HomeSection } from "@tuki/protocol";
import { scheduleRows } from "./automationHistory.ts";
import { activityStatus, isListed } from "./activity.ts";
import { hasWork, threadUpdated, type Thread } from "./model.ts";

export const homeSections = {
  prompt: "New prompt",
  attention: "Needs attention",
  running: "Running",
  recent: "Recent work",
} satisfies Record<HomeSection, string>;

export const isHomeSection = (name: string): name is HomeSection =>
  Object.hasOwn(homeSections, name);

/** Puts every section in the layout once. New sections follow the saved ones. */
export function arrangeHome(saved: readonly { section: string; hidden: boolean }[] = []) {
  const layout = new Map<HomeSection, HomePlacement>();
  const all = Object.keys(homeSections).map((section) => ({ section, hidden: false }));
  for (const { section, hidden } of [...saved, ...all])
    if (isHomeSection(section) && !layout.has(section)) layout.set(section, { section, hidden });
  return Array.from(layout.values());
}

export function moveSection(layout: readonly HomePlacement[], from: number, to: number) {
  const next = [...layout];
  const [placed] = next.splice(from, 1);
  if (placed) next.splice(to, 0, placed);
  return next;
}

const recentLimit = 8;

/** Sorts the summaries this viewer already has. Waiting threads appear under Needs attention. */
export function homeThreads(threads: Record<string, Thread>, project?: (root: string) => string) {
  const listed = Object.values(threads)
    .filter((thread) => isListed(thread) && !thread.waiting && hasWork(thread))
    .sort((a, b) => threadUpdated(b) - threadUpdated(a) || a.id.localeCompare(b.id));
  const isRunning = (thread: Thread) => activityStatus(thread) === "running";
  return {
    running: scheduleRows(listed.filter(isRunning), project),
    recent: scheduleRows(
      listed.filter((thread) => !isRunning(thread)),
      project,
    ).slice(0, recentLimit),
  };
}

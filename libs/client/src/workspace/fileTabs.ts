import { perHost } from "../host/host.ts";

export interface FileTab {
  path: string;
  line?: number;
}

// This renderer remembers locations only. Every selection rereads the file.
interface FileSession {
  folder: string;
  filter: string;
  tabs: FileTab[];
  active?: string;
}
export const fileSessions = perHost(() => new Map<string, FileSession>());

export function fileLocation(reference: string): FileTab {
  if (!/^[a-z]:[\\/]/i.test(reference))
    reference = reference.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  if (reference === ".") return { path: "" };
  const target = reference.match(/^(.*?)(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/);
  return target?.[1]
    ? { path: target[1], line: Number(target[2] ?? target[3]) }
    : { path: reference };
}

export function openFile(tabs: FileTab[], path: string, line?: number) {
  const index = tabs.findIndex((tab) => tab.path === path);
  if (index < 0) return [...tabs, { path, line }];
  return line ? tabs.with(index, { path, line }) : tabs;
}

export function closeFile(tabs: FileTab[], path: string) {
  const index = tabs.findIndex((tab) => tab.path === path);
  const remaining = tabs.filter((tab) => tab.path !== path);
  return { remaining, next: remaining[index] ?? remaining.at(-1) };
}

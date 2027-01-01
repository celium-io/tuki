import type { WorkspacePage } from "@tuki/protocol";
import type { Host } from "../host/host";

export type Part = Extract<WorkspacePage, { type: "part" }>;
export function previewQuery(path: string) {
  return /\.(zip|docx|xlsx|pptx)$/i.test(path)
    ? ({ type: "archive", path } as const)
    : /\.(png|jpe?g|gif|webp|mp4|webm|csv|pdf)$/i.test(path)
      ? ({ type: "part", path, offset: 0 } as const)
      : undefined;
}

export function decodePart(part: Part) {
  const decoded = atob(part.data);
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
  return bytes;
}

export async function readParts(
  host: Host,
  root: string,
  first: Part,
  signal: AbortSignal,
  progress?: (percent: number) => void,
  begin = 0,
  end = first.size,
) {
  if (
    first.size > 64 * 1024 * 1024 ||
    first.offset !== 0 ||
    begin < 0 ||
    end < begin ||
    end > first.size
  )
    throw Error("This file exceeds the preview limit.");
  const bytes = new Uint8Array(end - begin);
  let offset = begin;
  while (offset < end) {
    signal.throwIfAborted();
    host.lifetime.signal.throwIfAborted();
    const next: WorkspacePage =
      offset === 0
        ? first
        : await host.platform.workspace.query(root, {
            type: "part",
            path: first.path,
            version: first.version,
            offset,
          });
    signal.throwIfAborted();
    host.lifetime.signal.throwIfAborted();
    if (
      next.type !== "part" ||
      next.path !== first.path ||
      next.version !== first.version ||
      next.offset !== offset ||
      next.size !== first.size
    )
      throw Error("File changed. Refresh and try again.");
    const chunk = decodePart(next).subarray(0, end - offset);
    if (!chunk.length) throw Error("Incomplete file. Refresh and try again.");
    bytes.set(chunk, offset - begin);
    offset += chunk.length;
    progress?.(Math.floor((100 * (offset - begin)) / bytes.length));
  }
  return bytes;
}

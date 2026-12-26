import { z } from "zod";

const day = 24 * 60 * 60 * 1000;

export interface Freshness {
  updatedAt: number;
  refreshAfter: number;
}

interface Catalog<T> {
  key: string;
  url: string;
  entry: z.ZodType<T>;
  /** Return no entries for a response that can't be trusted. */
  read(response: Response): Promise<T[]>;
  current(): Freshness;
  update(freshness: Partial<Freshness>, models?: T[]): void;
}

/**
 * Keep one public file current with at most one download a day. The request names
 * the file and nothing about this viewer. Returns whether a download succeeded, or
 * nothing if none was due.
 */
export async function refreshCatalog<T>({
  key,
  url,
  entry,
  read,
  current,
  update,
}: Catalog<T>): Promise<boolean | undefined> {
  const now = Date.now();
  const { updatedAt, refreshAfter } = current();
  if (now < refreshAfter) return;
  // Coalesce simultaneous opens and avoid retrying on every click when offline.
  update({ refreshAfter: now + 5 * 60 * 1000 });
  try {
    const saved = localStorage.getItem(key);
    const cached =
      saved &&
      z
        .object({ updatedAt: z.number().int().positive(), models: z.array(entry).min(1) })
        .parse(JSON.parse(saved));
    // Storage can lag behind the current window when a previous write failed.
    if (cached && updatedAt < cached.updatedAt && cached.updatedAt <= now) {
      update({ updatedAt: cached.updatedAt }, cached.models);
      if (now - cached.updatedAt < day) {
        update({ refreshAfter: cached.updatedAt + day });
        return;
      }
    }
  } catch {
    // Storage may be unavailable or contain a damaged entry.
  }
  let models: T[] = [];
  try {
    const response = await fetch(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) models = await read(response);
  } catch {
    // Keep the last usable entries when offline or given a damaged file.
  }
  if (!models.length) return false;
  update({ updatedAt: now, refreshAfter: now + day }, models);
  try {
    localStorage.setItem(key, JSON.stringify({ updatedAt: now, models }));
  } catch {
    // The entries still apply until this window closes.
  }
  return true;
}

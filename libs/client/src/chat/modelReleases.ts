import { z } from "zod";
import { create } from "zustand";
import { type Freshness, refreshCatalog } from "./publicCatalog.ts";

const model = z.object({
  id: z
    .string()
    .max(256)
    .regex(/^[^/\s]+\/[^/\s]+$/),
  name: z.string().trim().min(1).max(256),
  release_date: z.union([z.iso.date(), z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)]),
});
// The same short ID or display name can belong to more than one lab.
type Dates = ReadonlyMap<string, string>;
function releaseDates(models: z.infer<typeof model>[]): Dates {
  const dates = new Map<string, string>();
  for (const { id, name, release_date } of models) {
    for (const key of [id, id.slice(id.indexOf("/") + 1), "name:" + name.toLowerCase()]) {
      dates.set(key, dates.has(key) ? "" : release_date);
    }
  }
  return dates;
}

export function modelDate(dates: Dates, id: string, name: string) {
  return dates.get(id) ?? dates.get("name:" + name.toLowerCase()) ?? "";
}

interface ReleaseState extends Freshness {
  dates: Dates;
}

export const useModelReleases = create<ReleaseState>(() => ({
  dates: new Map(),
  updatedAt: 0,
  refreshAfter: 0,
}));

export function refreshModelReleases() {
  return refreshCatalog({
    key: "tuki:model-releases:v1",
    url: "https://models.dev/models.json",
    entry: model,
    async read(response) {
      const data: unknown = await response.json();
      if (!data || typeof data !== "object" || Array.isArray(data)) return [];
      const models: z.infer<typeof model>[] = [];
      for (const [id, entry] of Object.entries(data)) {
        const parsed = model.safeParse(entry);
        if (parsed.success && parsed.data.id === id) models.push(parsed.data);
      }
      return models;
    },
    current: useModelReleases.getState,
    update: (freshness, models) =>
      useModelReleases.setState(models ? { ...freshness, dates: releaseDates(models) } : freshness),
  });
}

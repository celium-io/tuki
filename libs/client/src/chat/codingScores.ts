import type { ConfigChoice } from "@tuki/protocol";
import { z } from "zod";
import { create } from "zustand";
import { displayName } from "./modelChoices.ts";
import { type Freshness, refreshCatalog } from "./publicCatalog.ts";

// LiveBench gives every edition its own tasks, so scores from two editions can't be
// compared. Move to a new edition by hand. See the client README.
export const scoreSource = {
  name: "LiveBench 2.0 Coding",
  home: "https://livebench.ai",
  edition: "2026-12-16",
  table: "https://livebench.ai/data/20261216/table.csv",
};

const score = z.tuple([
  z.string().regex(/^[a-z0-9][a-z0-9.-]{0,127}$/),
  z.number().min(0).max(100),
]);
type Score = z.infer<typeof score>;

// The Coding column of the LiveBench 2.0 results by LiveBench, https://livebench.ai,
// used under CC BY 4.0, https://creativecommons.org/licenses/by/4.0/. Other columns removed.
const bundled: Score[] = [
  ["claude-fable-5.2", 79.2],
  ["claude-haiku-5.5", 68.8],
  ["claude-opus-5.5", 79.3],
  ["claude-opus-5.6", 88.5],
  ["claude-sonnet-5.5", 68.7],
  ["claude-sonnet-5.6", 88.1],
  ["deepseek-v4.1-flash-1017", 64.1],
  ["deepseek-v4.1-flash-1214", 67.3],
  ["ergo-1.0", 65.6],
  ["gemini-4-carbon", 83.3],
  ["gemini-4-hydrogen", 68.6],
  ["gemini-4-neon", 79],
  ["gemini-helium", 73.8],
  ["glm-5.3-flash", 63.4],
  ["glm-5.4", 60.4],
  ["gpt-6-luna", 58.1],
  ["gpt-6.1-terra", 77.7],
  ["gpt-6.2-sol", 77.8],
  ["gpt-6.3-astra", 88.6],
  ["grok-4.7", 50.3],
  ["inkling-2-mini", 46.4],
  ["inkling-2-small", 69.8],
  ["kimi-k3.1-pro", 51],
  ["mimo-v2.6-pro", 42],
  ["minimax-m3.1-flash", 53.7],
  ["minimax-m4", 60.2],
  ["mistral-5-flash", 66.3],
  ["mistral-5-nano", 61.5],
  ["mistral-large-4-0", 56],
  ["muse-ember-1.1", 56.8],
  ["muse-glimmer-1.5", 55.6],
  ["muse-spark-1.3", 64],
  ["muse-wonder-1.0", 56.9],
  ["nemotron-super-vl-3.5-nvfp4", 16.7],
  ["nemotron-super-vl-3.5", 33.7],
  ["qwen4-35b-a3b", 53.1],
  ["qwen4-max", 47.1],
];
const bundledAt = Date.UTC(2026, 11, 25);

// The IDs that each scored family's own lab goes by in a "lab/model" ID.
const labs: Record<string, string[]> = {
  claude: ["anthropic"],
  deepseek: ["deepseek", "deepseek-ai"],
  ergo: ["amazon"],
  gemini: ["google"],
  glm: ["zai", "z-ai", "zai-org", "zhipuai"],
  gpt: ["openai"],
  grok: ["xai", "x-ai"],
  inkling: ["thinkingmachines"],
  kimi: ["moonshotai"],
  mimo: ["xiaomi", "xiaomimimo"],
  minimax: ["minimax", "minimaxai"],
  mistral: ["mistral", "mistralai"],
  muse: ["meta"],
  nemotron: ["nvidia"],
  qwen: ["alibaba", "qwen"],
};

// "Claude Opus 5.6", "Opus 5.6 (1M context)" and "claude-opus-5-6[1m]" are one model.
// Any other qualifier stays, so a preview or a dated variant never matches.
function key(name: string) {
  const base = name
    .trim()
    .replace(/\s*(?:\[\d+m\]|\(\d+m context\))$/i, "")
    .replace(/^gpt (?=\d)/i, "gpt-");
  return displayName({ id: base, name: base })
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/(\d)-(?=\d)/g, "$1.");
}

type Scores = ReadonlyMap<string, number | undefined>;
function byModel(models: Score[]): Scores {
  const scores = new Map<string, number | undefined>();
  // Two results for one name are ambiguous.
  for (const [id, value] of models) scores.set(key(id), scores.has(key(id)) ? undefined : value);
  return scores;
}

/** Find the score for exactly this model and version. Never guess from a similar name. */
export function codingScore(scores: Scores, choice: ConfigChoice) {
  const path = choice.id.toLowerCase().split("/");
  const id = path.pop()!;
  const own = key(id);
  const label = displayName(choice).split("/");
  const named = key(label.pop()!);
  const makers = labs[/^[a-z]+/.exec(id)?.[0] ?? ""];
  // An ID that states a version decides. A name can only contradict it.
  if (/\d/.test(own) || scores.has(own)) {
    for (const prefix of [path, label])
      if (prefix.length && !makers?.includes(prefix.at(-1)!.toLowerCase())) return;
    // A conflicting version or variant may be absent from this edition altogether.
    if (named !== own && (/\d/.test(named) || named.startsWith(own + "-") || scores.has(named)))
      return;
    return scores.get(own);
  }
  // A bare family alias can supply its version in the name. Don't drop a namespace or variant.
  if (path.length || label.length) return;
  if (id !== "default" && own !== named.split("-")[0]) return;
  return scores.get(named);
}

function readTable(text: string): Score[] {
  const [header, ...lines] = text.trim().split(/\r?\n/);
  const columns = header?.split(",") ?? [];
  const model = columns.indexOf("model");
  // LiveBench also publishes a separate Long Agentic column. Match this one exactly.
  const coding = columns.indexOf("coding");
  if (model < 0 || coding < 0 || new Set(columns).size !== columns.length) return [];
  return lines.flatMap((line) => {
    const cells = line.split(",");
    // A blank cell means the model has no result, which differs from a score of zero.
    const value = cells[coding]?.trim();
    if (cells.length !== columns.length || !value || !/^\d+(?:\.\d+)?$/.test(value)) return [];
    const parsed = score.safeParse([cells[model], Number(value)]);
    return parsed.success ? [parsed.data] : [];
  });
}

interface ScoreState extends Freshness {
  scores: Scores;
  /** The last check failed, so the scores may be out of date. */
  stale: boolean;
}

export const useCodingScores = create<ScoreState>(() => ({
  scores: byModel(bundled),
  updatedAt: bundledAt,
  refreshAfter: 0,
  stale: false,
}));

export async function refreshCodingScores() {
  const refreshed = await refreshCatalog({
    key: "tuki:coding-scores:" + scoreSource.edition,
    url: scoreSource.table,
    entry: score,
    read: async (response) => readTable(await response.text()),
    current: useCodingScores.getState,
    // Another window may have saved newer scores since this one failed to check.
    update: (freshness, models) =>
      useCodingScores.setState(
        models ? { ...freshness, scores: byModel(models), stale: false } : freshness,
      ),
  });
  if (refreshed !== undefined) useCodingScores.setState({ stale: !refreshed });
}

// The order belongs to this device, like the rest of the picker's display.
const sortKey = "tuki.models.sort";
export const useModelSort = create<{ coding: boolean; setCoding(coding: boolean): void }>(
  (set) => ({
    coding: savedSort(),
    setCoding(coding) {
      set({ coding });
      try {
        if (coding) localStorage.setItem(sortKey, "coding");
        else localStorage.removeItem(sortKey);
      } catch {
        // The choice still applies until this window closes.
      }
    },
  }),
);
function savedSort() {
  try {
    return globalThis.localStorage?.getItem(sortKey) === "coding";
  } catch {
    return false;
  }
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { codingScore, refreshCodingScores, scoreSource, useCodingScores } from "./codingScores.ts";

const table = (...rows: string[]) =>
  new Response(["model,long_agentic,coding,design", ...rows].join("\n"));

function storage(t: import("node:test").TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const original = useCodingScores.getState();
  const saved = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    },
  });
  t.after(() => {
    useCodingScores.setState(original, true);
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  return { saved, original };
}

test("a score needs the exact model and version, whichever way an agent names it", async (t) => {
  storage(t);
  t.mock.method(globalThis, "fetch", async () =>
    table(
      "claude-opus-5.6,1,88.5,1",
      "claude-opus-5.5,1,79.3,1",
      "gpt-6.3-astra,1,88.6,1",
      "gemini-helium,1,73.8,1",
      "mistral-large-4-0,1,56,1",
      "muse-wonder-1.0,1,0,1",
      "kimi-k3.1-pro,1,40,1",
      "kimi-k3-1-pro,1,60,1",
      "grok-4.7,99,,1",
      "glm-5.4,99,n/a,1",
      "qwen4-max,99,101,1",
    ),
  );
  await refreshCodingScores();
  const { scores } = useCodingScores.getState();
  const score = (id: string, name = id) => codingScore(scores, { id, name });

  for (const [id, name] of [
    ["claude-opus-5-6", "Claude Opus 5.6"],
    ["claude-opus-5.6", "Anything"],
    ["anthropic/claude-opus-5-6", "Anthropic/Claude Opus 5.6"],
    ["openrouter/anthropic/claude-opus-5.6", "Claude Opus 5.6"],
    ["opus", "Opus 5.6"],
    ["opus[1m]", "Opus 5.6 (1M context)"],
    ["claude-opus-5-6[1m]", "Opus 5.6 (1M context)"],
  ] as const)
    assert.equal(score(id, name), 88.5, `${id} is Opus 5.6`);
  assert.equal(score("gpt-6.3-astra", "GPT-6.3 Astra"), 88.6);
  assert.equal(score("gpt-6.3-astra", "GPT 6.3 Astra"), 88.6);
  assert.equal(score("google/gemini-helium", "Gemini Helium"), 73.8);
  assert.equal(score("mistral-large-4.0", "Mistral Large 4.0"), 56);
  assert.equal(score("muse-wonder-1.0", "Muse Wonder"), 0, "zero is a result");
  assert.equal(
    codingScore(scores, {
      id: "default",
      name: "Default (recommended)",
      resolvedModel: "Opus 5.6",
    }),
    88.5,
  );

  for (const [id, name, reason] of [
    ["acme/claude-opus-5.6", "Claude Opus 5.6", "another lab's model"],
    ["acme/opus", "Opus 5.6", "another lab's alias"],
    ["acme:opus", "Claude Opus 5.6", "a namespaced alias"],
    ["opus-preview", "Claude Opus 5.6", "a preview alias"],
    ["acme-opus-distill", "Claude Opus 5.6", "a derived model alias"],
    ["river", "Claude Opus 5.6", "an unrelated alias"],
    ["anthropic/acme/claude-opus-5.6", "Claude Opus 5.6", "another lab's copy behind a gateway"],
    ["acme:claude-opus-5.6", "Claude Opus 5.6", "another lab in an ID without a path"],
    ["acme-opus-5.6-distill-8b", "Opus 5.6", "a model distilled from it"],
    ["opus-5.5", "Opus 5.6", "a short ID and name that disagree"],
    ["opus-5-6-20261120", "Opus 5.6", "a dated short ID"],
    ["us.anthropic.claude-opus-5-5-v1:0", "Opus 5.6", "a cloud ID for another version"],
    ["claude-opus-5-5", "Claude Opus 5.6", "an ID and name that disagree"],
    ["claude-opus-5.6", "Claude Opus 5.7", "an unscored version in the name"],
    ["claude-opus-5.6", "Claude Opus 5.6 Preview", "a preview in the name"],
    ["gemini-helium", "Gemini Helium Preview", "a variant of a named release"],
    ["claude-opus-5.6", "Acme/Claude Opus 5.6", "a different lab in the name"],
    ["claude-opus-5", "Claude Opus 5.6", "an older version under a newer name"],
    ["claude-opus-5-6-20261120", "Claude Opus 5.6", "a dated variant"],
    ["gpt-6.3-astra-healthcare", "GPT-6.3 Astra Healthcare", "a specialized variant"],
    ["gpt-6.3-astra-preview", "GPT-6.3 Astra", "a preview"],
    ["opus", "Opus", "a name without a version"],
    ["opus", "Opus 5", "a shorter version"],
    ["mistral-large-4", "Mistral Large 4", "a neighboring version"],
    ["default", "Default (recommended)", "an unnamed default"],
    ["kimi-k3.1-pro", "Kimi K3.1 Pro", "two results for one name"],
    ["grok-4.7", "Grok 4.7", "a blank result"],
    ["glm-5.4", "GLM-5.4", "a result marked n/a"],
    ["qwen4-max", "Qwen4 Max", "an impossible result"],
    ["meadow", "Meadow 7.2", "an unlisted model"],
  ] as const)
    assert.equal(score(id, name), undefined, `no score for ${reason}`);
});

test("coding scores work offline, refresh daily and survive a damaged file", async (t) => {
  const { saved, original } = storage(t);
  let now = original.updatedAt + 60_000;
  t.mock.method(Date, "now", () => now);
  const opus = () =>
    codingScore(useCodingScores.getState().scores, { id: "claude-opus-5-6", name: "" });
  const request = t.mock.method(globalThis, "fetch", async (): Promise<Response> => {
    throw new Error("Offline");
  });

  // The first use without a connection still has the scores Tuki ships.
  await Promise.all([refreshCodingScores(), refreshCodingScores()]);
  assert.equal(request.mock.callCount(), 1);
  const [url, init] = request.mock.calls[0]!.arguments as unknown as [string, RequestInit];
  assert.equal(url, scoreSource.table);
  assert.ok(url.includes(`/${scoreSource.edition.replaceAll("-", "")}/`), "show the edition used");
  assert.equal(init.credentials, "omit");
  assert.equal(init.referrerPolicy, "no-referrer");
  assert.equal(init.redirect, "error");
  assert.equal(init.body, undefined);
  assert.equal(init.method, undefined);
  assert.equal(opus(), 88.5);
  assert.equal(useCodingScores.getState().stale, true);
  assert.equal(useCodingScores.getState().updatedAt, original.updatedAt);
  assert.equal(saved.size, 0);

  // Retry later in the same window. A 200 that isn't the table changes nothing.
  for (const body of [
    "<!doctype html><title>Moved</title>",
    "",
    "model,agentic_coding\nclaude-opus-5.6,12",
    "model,long_agentic\nclaude-opus-5.6,12",
    "model,coding",
    "model,long_agentic,coding,design\nclaude-opus-5.6,88,  ,22",
    "model,long_agentic,coding,design\nclaude-opus-5.6,99,22",
    "model,coding\nclaude-opus-5.6,0x12",
    "model,coding,coding\nclaude-opus-5.6,33,77",
  ]) {
    now += 5 * 60 * 1000;
    request.mock.mockImplementation(async () => new Response(body));
    await refreshCodingScores();
    assert.equal(opus(), 88.5, `kept the scores after ${JSON.stringify(body)}`);
    assert.equal(useCodingScores.getState().stale, true);
    assert.equal(saved.size, 0);
  }

  now += 5 * 60 * 1000;
  request.mock.mockImplementation(async () => table("claude-opus-5.6,12,90.1,34"));
  await refreshCodingScores();
  assert.equal(opus(), 90.1, "read Coding, never Long Agentic");
  assert.equal(useCodingScores.getState().stale, false);
  assert.equal(useCodingScores.getState().updatedAt, now);
  assert.deepEqual(
    [...saved.values()].map((text) => JSON.parse(text)),
    [{ updatedAt: now, models: [["claude-opus-5.6", 90.1]] }],
  );
  const calls = request.mock.callCount();

  // A restart within the day reads the saved copy, then the next day survives offline.
  now += 60 * 60 * 1000;
  useCodingScores.setState(original, true);
  await refreshCodingScores();
  assert.equal(opus(), 90.1);
  assert.equal(request.mock.callCount(), calls);
  now += 24 * 60 * 60 * 1000;
  useCodingScores.setState(original, true);
  request.mock.mockImplementation(async () => new Response("Busy", { status: 503 }));
  await refreshCodingScores();
  assert.equal(request.mock.callCount(), calls + 1);
  assert.equal(opus(), 90.1);
  assert.equal(useCodingScores.getState().stale, true);

  // Another window can check successfully after this one failed.
  now += 5 * 60 * 1000;
  const [saveKey] = saved.keys();
  saved.set(saveKey!, JSON.stringify({ updatedAt: now, models: [["claude-opus-5.6", 91.2]] }));
  await refreshCodingScores();
  assert.equal(request.mock.callCount(), calls + 1);
  assert.equal(opus(), 91.2);
  assert.equal(useCodingScores.getState().stale, false);

  // Newer scores in an updated Tuki win over an older saved copy.
  useCodingScores.setState({ ...original, updatedAt: now }, true);
  await refreshCodingScores();
  assert.equal(opus(), 88.5);
});

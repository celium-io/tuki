import { draft, diagrams, diffProgress, scores, whiteboard } from "./mutations/client.ts";
import { speech, stories } from "./mutations/desktop.ts";
import { watch } from "./mutations/watch.ts";
import { webHost } from "./mutations/web.ts";
import { status, providers, sessions } from "./mutations/protocol.ts";
import { agentTools, contextUnifier, accounts, sessionActions } from "./mutations/agents.ts";
import { appStorage } from "./mutations/storage.ts";
import { browserSecurity } from "./mutations/browser.ts";
import { phonesWorkspace, phones, hosts, boards, home } from "./mutations/pairing.ts";
import { merge, checkpoints, github, diffComments } from "./mutations/workspace.ts";
import { projects, projectContext, worktrees, projectActions } from "./mutations/projects.ts";
import { queue, prompt, failures, phrases, steering } from "./mutations/conversations.ts";
import { predictions, replySuggestions } from "./mutations/suggestions.ts";
import { sessionOptions, delegation } from "./mutations/sessions.ts";
import { workflows } from "./mutations/workflows.ts";

import { shared, type MutationSuite } from "./mutation-case.ts";

// Compare hosted baseline and detection times before moving suites between shards.
const shards: MutationSuite[][] = [
  [
    draft,
    diagrams,
    diffProgress,
    scores,
    whiteboard,
    speech,
    stories,
    webHost,
    watch,
    status,
    providers,
    agentTools,
    contextUnifier,
    projectContext,
  ],
  [sessions, appStorage],
  [accounts, phonesWorkspace, projectActions],
  [browserSecurity, steering, phones],
  [prompt, checkpoints, merge, predictions],
  [delegation, worktrees, sessionOptions],
  [hosts, boards, failures, sessionActions, phrases],
  [workflows, home, replySuggestions],
  [queue, projects, diffComments, github],
];
export const mutationSuites = shards.flat();
const names = mutationSuites.map((s) => s.name);
const clients = mutationSuites.filter((s) => s.client).map((s) => s.name);
const rust = mutationSuites.filter((s) => s.client || s.rust).map((s) => s.name);

const sharedSources = new Set(Object.values(shared).map((file) => "apps/server/src/" + file));

export const serverFixtures = ["libs/testing/peers/capabilities.ts"];

const fixtures = [
  "paths",
  "workspace-rpc",
  "server",
  "viewer",
  "threads",
  "workspace",
  "server-environment",
  "peers/agent",
  "peers/github",
].map((name) => "libs/testing/" + name + ".ts");

export function mutationInputs(suite: MutationSuite) {
  const files = new Set(suite.dependencies);
  for (const { root, file, spec, imports = [] } of suite.node ?? [])
    for (const path of [file, spec, ...imports]) files.add(root + "/" + path);
  for (const { file, spec } of [...(suite.rust ?? []), ...(suite.client ?? [])]) {
    files.add("apps/server/src/" + file);
    files.add(spec);
  }
  if (suite.rust || suite.client) for (const path of serverFixtures) files.add(path);
  if (suite.client) for (const path of fixtures) files.add(path);
  return files;
}

const inputs = new Map<string, string[]>();
for (const suite of mutationSuites) {
  for (const path of mutationInputs(suite))
    inputs.set(path, [...(inputs.get(path) ?? []), suite.name]);
}

export const mutationTool =
  /^\.github\/quality\/(?:run-mutations|mutations(?:\/[\w-]+)?|mutation-case|mutation-target)\.ts$/;

function casesFor(path: string) {
  if (sharedSources.has(path)) return rust;
  const cases = inputs.get(path);
  if (cases) return cases;
  if (mutationTool.test(path)) return names;
  if (path.startsWith("apps/server/tests/integration/")) return [];
  if (path.startsWith("apps/server/")) {
    // Browser-only tests do not participate in the WebSocket or Node suites.
    if (path === "apps/server/tests/browser.rs") return [];
    // Shared routing, persistence and adapter fixtures can affect any Rust case.
    return rust;
  }
  return [];
}

export function mutationShards(paths?: string[]) {
  const selected = new Set(paths ? paths.flatMap(casesFor) : names);
  return shards
    .map((group) =>
      group
        .map((s) => s.name)
        .filter((name) => selected.has(name))
        .join(" "),
    )
    .filter(Boolean);
}

// The final shards hold only client cases and can build independently while the
// other worker runs the Rust controls and the remaining cases. Leave CI shards alone.
export function mutationWorkers(selected: string[], jobs: number, cpus: number, gib: number) {
  const serial = { primary: selected, secondary: [], jobs, otherJobs: 0 };
  if (!Number.isSafeInteger(jobs) || jobs < 2 || cpus < 8 || gib < 16) return serial;
  if (!clients.every((name) => selected.includes(name))) return serial;
  const separate = new Set(
    shards
      .slice(Math.ceil(shards.length / 2))
      .flat()
      .map((s) => s.name),
  );
  const otherJobs = Math.floor(jobs / 2);
  return {
    primary: selected.filter((name) => !separate.has(name)),
    secondary: selected.filter((name) => separate.has(name)),
    jobs: jobs - otherJobs,
    otherJobs,
  };
}

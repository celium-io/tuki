import { readFile } from "node:fs/promises";
import { load } from "js-yaml";

export const root = new URL("../../../", import.meta.url);

// A nested Moon command needs the plugin registry and cache, but must discover its own workspace.
export function isParentMoonSetting(key: string) {
  return (
    key.startsWith("MOON_") && key !== "MOON_BUILTIN_REGISTRY_NAMESPACE" && key !== "MOON_HOME"
  );
}

export const skills = [
  "tuki-anti-patterns",
  "tuki-client",
  "tuki-design",
  "tuki-docs",
  "tuki-moon",
  "tuki-quality",
  "tuki-readme",
].map((name) => ".agents/skills/" + name + "/SKILL.md");

// Describe only the fields checked below. The tests read the actual YAML and
// assert each required job, command, and dependency.
export interface Step {
  id?: string;
  uses?: string;
  run?: string;
  shell?: string;
  if?: string;
  env: Record<string, string>;
  with: {
    name: string;
    path: string;
    pattern?: string;
    key: string;
    "shared-key"?: string;
    "restore-keys"?: string;
    tool?: string;
    ref?: string;
    "save-if"?: string;
    "fetch-depth": number;
    "persist-credentials": boolean;
    "sparse-checkout"?: string;
    "if-no-files-found": string;
    "include-hidden-files"?: boolean;
  };
}
export interface Job {
  name?: string;
  steps: Step[];
  env?: Record<string, string>;
  outputs: Record<string, string>;
  permissions?: Record<string, string>;
  "runs-on": string;
  if?: string;
  needs: string | string[];
  strategy: {
    "fail-fast": string | boolean;
    "max-parallel"?: string;
    matrix: { site?: string; cases: string; include: string; os?: string[] };
  };
}
export interface Workflow {
  on: {
    release: { types: string[] };
    push: { branches: string[]; paths: string[] };
    pull_request: { branches: string[] };
    merge_group: { branches: string[]; types: string[] };
  };
  env: Record<string, string>;
  jobs: Record<
    | "groups"
    | "sites"
    | "cancel-sites"
    | "verify"
    | "merge-ready"
    | "plan"
    | "repository"
    | "licenses"
    | "coverage"
    | "mutations"
    | "coverage-ui"
    | "coverage-server"
    | "mutation-cases"
    | "deploy",
    Job
  >;
  permissions: Record<string, string>;
  concurrency: {
    group: string;
    "cancel-in-progress": string | boolean;
    queue?: string;
  };
}
interface MoonTask {
  env?: Record<string, string>;
  deps: string[];
  inputs: string[];
  command: string;
  preset?: string;
  toolchains?: string[];
  options: {
    cache: boolean;
    runInCI: string;
    outputStyle?: string;
    shell?: boolean;
    runDepsInParallel?: boolean;
  };
}
interface MoonConfig {
  tasks: Record<string, MoonTask>;
  taskOptions: { cache: boolean };
  fileGroups: { sources: string[]; repository: string[] };
}
export async function readYaml<T = MoonConfig>(path: string) {
  return load(await readFile(new URL(path, root), "utf8")) as T;
}

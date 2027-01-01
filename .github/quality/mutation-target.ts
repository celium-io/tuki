import { Worker } from "node:worker_threads";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { execFileSync } from "node:child_process";
import { requireLocalDirectory } from "./clean.ts";

// Cargo can place intermediate artifacts outside the target. Keep both
// directories under the same lock, including during package cleanup.
export function mutationEnvironment(target: string, inherited = process.env) {
  return { ...inherited, CARGO_TARGET_DIR: target, CARGO_BUILD_BUILD_DIR: target };
}

export function resetMutationWorkspaceArtifacts(cwd: string, target: string) {
  // Package cleanup leaves the build script's incremental files behind.
  const debug = join(target, "debug");
  requireLocalDirectory(target);
  requireLocalDirectory(debug);
  const incremental = join(debug, "incremental");
  if (requireLocalDirectory(incremental)) rmSync(incremental, { recursive: true, maxRetries: 8 });
  execFileSync(
    "cargo",
    ["clean", "--package", "tuki-server", "--package", "tuki-protocol", "--package", "tuki-cli"],
    { cwd, env: mutationEnvironment(target), stdio: "pipe" },
  );
}

// Only third-party artifacts survive; owned packages and source copies are fresh.
export function lockMutationTarget(target: string) {
  mkdirSync(target, { recursive: true });
  const lock = join(target, ".tuki-mutation-lock");
  let fd: number;
  try {
    fd = openSync(lock, "wx");
  } catch (cause) {
    throw new Error(
      "Cannot lock mutation artifacts at " +
        lock +
        ". Check its owner PID; remove a stale lock only after that process has exited.",
      { cause },
    );
  }
  try {
    writeFileSync(fd, String(process.pid));
  } catch (error) {
    closeSync(fd);
    unlinkSync(lock);
    throw error;
  }
  return {
    [Symbol.dispose]() {
      closeSync(fd);
      unlinkSync(lock);
    },
  };
}

export async function verifyClientMutation(
  build: () => Promise<unknown>,
  check: (baseline: boolean) => void,
  isolateBaseline = false,
) {
  if (isolateBaseline) {
    check(true);
    await build();
    check(false);
    return;
  }
  // The baseline uses a separate pristine binary. Keep the target locked
  // until Cargo exits even if that baseline fails.
  const compilation = build();
  try {
    check(true);
  } finally {
    await compilation;
  }
  check(false);
}

// The parent runs its own synchronous tests while this worker runs. Record
// failures immediately but always wait for exit, even when the parent fails.
export function startMutationWorker(driver: string, args: string[], jobs: number) {
  const worker = new Worker(driver, {
    argv: args,
    env: { ...process.env, CARGO_BUILD_JOBS: String(jobs) },
  });
  let failure: Error | undefined;
  worker.on("error", (error: Error) => {
    failure = error;
  });
  const done = new Promise<number>((resolve) => worker.once("exit", resolve));
  return {
    async [Symbol.asyncDispose]() {
      const code = await done;
      if (failure) throw failure;
      if (code !== 0) throw new Error("Mutation worker exited with status " + code);
    },
  };
}

// Cargo has no stable query for the effective build.jobs setting. When a
// config could supply it, keep one worker and leave Cargo's environment alone.
export function mutationJobs(
  explicit: string | undefined,
  cpus: number,
  home: string,
  cwd: string,
) {
  if (explicit !== undefined) return Number(explicit);
  // A relative home resolves from the disposable build, and an empty value
  // falls back to the user's home. Let Cargo resolve both without an override.
  if (!isAbsolute(home)) return 1;
  const configured = (dir: string) =>
    existsSync(join(dir, "config.toml")) || existsSync(join(dir, "config"));
  if (configured(home)) return 1;
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (configured(join(dir, ".cargo"))) return 1;
    if (dirname(dir) === dir) return cpus;
  }
}

import { existsSync } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

import type {
  LaunchEvent,
  RunningServer,
  RunningWebHost,
  WebHostReady,
  StartupFailure,
  PhoneFailure,
} from "@tuki/protocol";
import { PROTOCOL_VERSION } from "@tuki/protocol/constants";
import type { HostWarning } from "@tuki/client/shared/view";

export function sourceRuntime(repo: string) {
  const binary = process.platform === "win32" ? "tuki-server.exe" : "tuki-server";
  return {
    packaged: false as const,
    // Source launches can change the executable between server restarts.
    get server() {
      return process.env.TUKI_SERVER_BIN || join(repo, "target/debug", binary);
    },
    web: join(repo, "apps/web"),
    node: process.execPath,
    claude: process.env.TUKI_CLAUDE_ADAPTER,
    codex: process.env.TUKI_CODEX_ADAPTER,
  };
}

export function packagedRuntime(resources: string, platform = process.platform) {
  const exe = platform === "win32" ? ".exe" : "";
  return {
    packaged: true as const,
    server: join(resources, "server/tuki-server" + exe),
    web: join(resources, "web"),
    node: join(resources, "runtime/node" + exe),
    npm: join(resources, "runtime/node_modules/npm/bin/npm-cli.js"),
    claude: undefined,
    codex: undefined,
  };
}

type Runtime = ReturnType<typeof sourceRuntime | typeof packagedRuntime>;

const failures: Record<StartupFailure, string> = {
  damagedDatabase: "The history database is damaged. Restore a backup into a separate profile.",
  wrongDatabase:
    "The history file is not a Tuki database. Check the profile folder or restore a backup.",
  newerProfile: "A newer Tuki version created this profile. Update Tuki before opening it.",
  unreadableConversation:
    "Tuki could not read a saved conversation or profile record. Keep the original folder and restore a backup into a separate profile.",
  permissionDenied:
    "Tuki cannot read or write this profile. Check folder permissions and try again.",
  busy: "The profile is busy. Close any other program using its database and try again.",
  diskFull: "There is no room to save the profile. Free disk space and try again.",
  unknown:
    "Tuki could not open this profile. Check the folder and available disk space, then try again.",
};

export class ProfileError extends Error {
  readonly folder: string;
  constructor(folder: string, message: string) {
    super(message + "\n\nProfile: " + folder);
    this.folder = folder;
  }
}

export async function launchServer(
  runtime: Runtime,
  dataDir: string,
  origin: string | undefined,
  browserHost: "desktop" | "headless",
  {
    workspace,
    userDataDir,
    onProgress,
    onWarning,
  }: {
    workspace?: string;
    userDataDir?: string;
    onProgress?: (completed: number, total: number) => void;
    onWarning?: (warning?: HostWarning) => void;
  } = {
    workspace: process.env.TUKI_WORKSPACE,
  },
) {
  const { server: path, node, claude, codex, packaged } = runtime;
  const flags = ["--desktop-launch", "--exit-on-stdin-eof"];
  if (packaged) {
    flags.push("--require-project");
    const files = [path, node, runtime.npm];
    for (const file of files) {
      if (!(await stat(file).catch(() => undefined))?.isFile())
        throw new Error("The Tuki installation is incomplete. Reinstall Tuki and try again.");
    }
  }
  const token = randomBytes(32).toString("hex");
  const service = join(runtime.web, "host.ts");
  const hasWeb = existsSync(service) && existsSync(join(runtime.web, "dist/index.html"));
  const address = process.env.TUKI_REMOTE_ORIGIN;
  const configuredPort = process.env.TUKI_REMOTE_PORT;
  // Only test for intent here. Rust must validate the exact, untrimmed address.
  const phoneRequested = Boolean(address?.trim() || configuredPort?.trim());
  const external = Number(configuredPort);
  // "auto" is reserved for the private listener behind a numeric public port.
  const validPort = /^\d+$/.test(configuredPort ?? "") && external > 0 && external <= 65535;
  const child = spawn(path, claude ? [...flags, "--", node, claude] : flags, {
    env: {
      ...process.env,
      TUKI_HOST: "127.0.0.1",
      TUKI_PORT: "0",
      TUKI_TOKEN: token,
      TUKI_WORKSPACE: workspace ? resolve(workspace) : undefined,
      // A restored or test profile must never share the default profile's private context.
      TUKI_MANAGED_HOME:
        process.env.TUKI_DATA_DIR || userDataDir ? undefined : join(homedir(), ".tuki"),
      TUKI_RENDERER_ORIGIN: origin,
      TUKI_CODEX_COMMAND: codex ? JSON.stringify([node, codex]) : undefined,
      TUKI_AGENT_NODE: node,
      TUKI_AGENTS_FILE: undefined,
      TUKI_CLIENT_TOKEN: randomBytes(32).toString("hex"),
      TUKI_DATA_DIR: dataDir,
      TUKI_LAUNCHER_PID: hasWeb ? String(process.pid) : undefined,
      TUKI_REMOTE_ORIGIN: phoneRequested ? address : undefined,
      TUKI_REMOTE_PORT:
        !phoneRequested || configuredPort === undefined
          ? undefined
          : validPort
            ? hasWeb
              ? "auto"
              : configuredPort
            : "0",
      TUKI_BROWSER_HOST: browserHost,
      ELECTRON_RUN_AS_NODE: packaged ? undefined : "1",
    },
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const phoneErrors: Record<PhoneFailure, string> = {
    invalidOrigin:
      "Use your private HTTPS address without a path or trailing slash, then restart Tuki.",
    invalidPort: "Choose an available phone port from 1 to 65535, then restart Tuki.",
    portBusy:
      "Phone access is off. Port " +
      external +
      " is unavailable. Free the port or choose another one and restart Tuki.",
    unavailable: "Phone access is off. Check the saved devices and phone port, then restart Tuki.",
  };
  let phoneError: PhoneFailure | undefined;
  let warning: HostWarning | undefined;
  const warn = (next?: HostWarning) => {
    warning = next;
    onWarning?.(next);
  };
  const reportPhone = (reason?: PhoneFailure) =>
    warn(reason && { kind: "phone", reason, message: phoneErrors[reason] });
  let stopWeb: (() => Promise<void>) | undefined;
  const exited = new Promise<void>((done) => child.once("exit", () => done())).then(() =>
    stopWeb?.(),
  );
  let stopping: Promise<void> | undefined;
  const stop = () => {
    if (stopping) return stopping;
    child.stdin.end();
    // Chromium may spend two seconds exiting and five retrying profile removal.
    const timer = setTimeout(() => child.kill(), 8_000).unref();
    stopping = exited.then(() => {
      clearTimeout(timer);
      return removeDescriptor(dataDir, child.pid);
    });
    return stopping;
  };
  const port = await new Promise<number | undefined>((done, reject) => {
    let chooseProject = false;
    let failure: StartupFailure = "unknown";
    let completed = 0;
    const timer = setTimeout(() => {
      stop();
      reject(
        new ProfileError(
          dataDir,
          "Tuki stopped making progress while opening your profile. Check the drive and try again.",
        ),
      );
    }, 30_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // Wait until the process has released the profile lock and stdout has drained.
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && chooseProject) return done(undefined);
      reject(new ProfileError(dataDir, failures[failure]));
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        const event: LaunchEvent = JSON.parse(line);
        if (event.event === "startupFailed" && Object.hasOwn(failures, event.reason))
          failure = event.reason;
        if (event.event === "phoneUnavailable" && Object.hasOwn(phoneErrors, event.reason))
          phoneError = event.reason;
        if (
          event.event === "restoring" &&
          Number.isSafeInteger(event.completed) &&
          Number.isSafeInteger(event.total) &&
          event.completed > completed &&
          event.completed <= event.total
        ) {
          completed = event.completed;
          timer.refresh();
          onProgress?.(completed, event.total);
        }
        if (packaged && event.event === "chooseProject") {
          chooseProject = true;
          return;
        }
        if (event.event !== "listening" || !Number.isInteger(event.port)) return;
        clearTimeout(timer);
        done(event.port);
      } catch {
        /* Ignore output outside the launcher protocol. */
      }
    });
  }).catch(async (error) => {
    // A timed-out launch still owns its child until shutdown completes.
    await stopping;
    throw error;
  });
  if (port === undefined) return;
  console.info("[tuki] server listening on loopback port", port);
  const api = { port, pid: child.pid!, launcherPid: hasWeb ? process.pid : null };
  if (hasWeb) {
    // Keep retries and the in-flight child owned by this server, including
    // when Quit races readiness or the delay between two attempts.
    let closing = false;
    let timer: NodeJS.Timeout | undefined;
    let active: ReturnType<typeof startWeb> | undefined;
    let attempts = 0;
    stopWeb = async () => {
      closing = true;
      clearTimeout(timer);
      const host = await active?.catch(() => undefined);
      await host?.stop();
    };
    const restart = () => {
      if (closing || stopping) return;
      if (++attempts > 3) {
        warn({
          kind: "web",
          message: "Web and phone access are offline. Restart Tuki to try again.",
        });
        return;
      }
      warn({
        kind: "web",
        retrying: true,
        message: "Web and phone access are offline. Reconnecting…",
      });
      timer = setTimeout(() => void launch(), 500 * 2 ** (attempts - 1));
    };
    const launch = async () => {
      if (closing || stopping) return;
      active = startWeb(node, service, dataDir, api, packaged);
      try {
        const host = await active;
        if (closing || stopping) return;
        reportPhone(host.phoneUnavailable ? "portBusy" : phoneError);
        const since = Date.now();
        void host.closed.then(() => {
          if (Date.now() - since >= 30000) attempts = 0;
          restart();
        });
      } catch {
        restart();
      }
    };
    await launch();
    if (closing) {
      await exited;
      throw new ProfileError(dataDir, "The server stopped while opening this profile. Try again.");
    }
  } else reportPhone(phoneError);
  return {
    ...connectionInfo(dataDir, api, token),
    stop,
    exited,
    warning: () => warning,
  };
}

// A killed server leaves its access token in running.json. Another server can own
// the profile by now, so only remove the file that this one wrote.
async function removeDescriptor(dataDir: string, pid: number | undefined) {
  const file = join(dataDir, "running.json");
  try {
    if (!pid || JSON.parse(await readFile(file, "utf8")).pid !== pid) return;
    // Windows can refuse while a virus scanner reads the file. Only recursive removal retries.
    await rm(file, { recursive: true, force: true, maxRetries: 8 });
  } catch {
    // A clean exit already removed it. The next server replaces whatever is left.
  }
}

async function startWeb(
  node: string,
  service: string,
  dataDir: string,
  api: ApiIdentity,
  packaged: boolean,
) {
  const processHost = spawn(node, [service, String(api.port), "--optional-phone"], {
    env: {
      ...process.env,
      TUKI_DATA_DIR: dataDir,
      ELECTRON_RUN_AS_NODE: packaged ? undefined : "1",
    },
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const closed = new Promise<void>((done) => processHost.once("close", () => done()));
  const stop = async () => {
    processHost.stdin.end();
    const timer = setTimeout(() => processHost.kill(), 3000);
    await closed;
    clearTimeout(timer);
  };
  const ready = new Promise<WebHostReady>((resolve, reject) => {
    processHost.once("error", reject);
    processHost.once("close", () => reject(new Error("Browser host failed to start.")));
    createInterface({ input: processHost.stdout }).once("line", (line) => {
      try {
        const event: WebHostReady = JSON.parse(line);
        if (typeof event.phoneUnavailable === "boolean") return resolve(event);
      } catch {
        /* Fail closed on malformed startup output. */
      }
      reject(new Error("Missing browser address."));
    });
  });
  const timer = setTimeout(() => processHost.kill(), 10000);
  try {
    const event = await ready;
    const host = await browserHost(dataDir, api);
    if (
      !host ||
      host.pid !== processHost.pid ||
      host.port !== event.port ||
      host.phoneUnavailable !== event.phoneUnavailable
    )
      throw new Error("Browser host identity changed.");
    return { phoneUnavailable: event.phoneUnavailable, closed, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

type ApiIdentity = Pick<RunningServer, "port" | "pid" | "launcherPid">;

// An independent browser can start or exit while desktop keeps the same API socket.
async function browserHost(dataDir: string, api: ApiIdentity) {
  try {
    const host: RunningWebHost = JSON.parse(await readFile(join(dataDir, "web.json"), "utf8"));
    if (
      host.serverPid !== api.pid ||
      host.apiPort !== api.port ||
      (host.launcherPid ?? null) !== (api.launcherPid ?? null) ||
      !Number.isInteger(host.port) ||
      host.port <= 0 ||
      host.port > 65535 ||
      host.port === api.port ||
      host.pid === api.pid ||
      typeof host.phoneUnavailable !== "boolean" ||
      (host.instanceId != null && !host.instanceId)
    )
      return;
    const processes = [api.pid, host.pid];
    if (api.launcherPid != null) processes.push(api.launcherPid);
    for (const pid of processes) {
      if (!Number.isInteger(pid) || pid <= 0) return;
      process.kill(pid, 0);
    }
    const origin = "http://127.0.0.1:" + host.port;
    const response = await fetch(origin + "/", {
      method: "HEAD",
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    if (
      response.ok &&
      response.headers.get("x-tuki-host") === String(host.pid) &&
      response.headers.get("x-tuki-instance") === (host.instanceId ?? null)
    )
      return { ...host, origin };
  } catch {
    // A missing, incomplete or stale browser descriptor does not affect API access.
    return;
  }
}

function connectionInfo(dataDir: string, api: ApiIdentity, token: string) {
  return {
    endpoint: async () => ({
      url: "ws://127.0.0.1:" + api.port + "/client",
      token,
      browserOrigin: (await browserHost(dataDir, api))?.origin,
    }),
    /** Where this app relays CDP for the native tabs it hosts. */
    hostUrl: "ws://127.0.0.1:" + api.port + "/browser/host?token=" + token,
  };
}
export async function existingServer(dataDir: string, packagedVersion?: string) {
  try {
    const api: RunningServer = JSON.parse(await readFile(join(dataDir, "running.json"), "utf8"));
    const { port, token, pid, serverVersion, protocolVersion } = api;
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || !Number.isInteger(pid) || pid <= 0)
      return;
    process.kill(pid, 0);
    const response = await fetch("http://127.0.0.1:" + port + "/health", {
      signal: AbortSignal.timeout(1500),
      redirect: "error",
    });
    if (!response.ok || (await response.text()) !== "ok") return;
    if (
      typeof token === "string" &&
      token &&
      (packagedVersion === undefined ||
        (serverVersion === packagedVersion && protocolVersion === PROTOCOL_VERSION))
    ) {
      return { ...connectionInfo(dataDir, api, token), pid };
    }
  } catch {
    /* There is no active server for this profile. */
    return;
  }
  throw new Error(
    "This profile is open in an incompatible Tuki server. Close that server and reopen Tuki.",
  );
}

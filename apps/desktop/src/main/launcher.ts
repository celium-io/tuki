import { existsSync } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

import type { LaunchEvent, RunningServer } from "@tuki/protocol";
import { PROTOCOL_VERSION } from "@tuki/protocol/constants";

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

export async function launchServer(
  runtime: Runtime,
  dataDir: string,
  origin: string | undefined,
  browserHost: "desktop" | "headless",
  { workspace, userDataDir }: { workspace?: string; userDataDir?: string } = {
    workspace: process.env.TUKI_WORKSPACE,
  },
) {
  const { server: path, node, claude, codex, packaged } = runtime;
  const flags = ["--exit-on-stdin-eof"];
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
  const external = Number(process.env.TUKI_REMOTE_PORT);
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
      TUKI_REMOTE_PORT:
        hasWeb && Number.isInteger(external) && external > 0 && external <= 65535
          ? "auto"
          : process.env.TUKI_REMOTE_PORT,
      TUKI_BROWSER_HOST: browserHost,
      ELECTRON_RUN_AS_NODE: packaged ? undefined : "1",
    },
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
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
    const timer = setTimeout(() => {
      stop();
      reject(new Error("Timed out waiting for the Rust server"));
    }, 10_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // Wait until the process has released the profile lock and stdout has drained.
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && chooseProject) return done(undefined);
      reject(new Error("Server stopped during startup (" + code + ")"));
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        const event: LaunchEvent = JSON.parse(line);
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
  if (hasWeb) {
    try {
      stopWeb = await startWeb(node, service, dataDir, port, packaged);
      if (child.exitCode !== null || child.signalCode !== null) {
        await stopWeb();
        throw new Error("Server stopped during startup");
      }
    } catch (error) {
      await stop();
      throw error;
    }
  }
  return { ...connectionInfo(dataDir, port, token, child.pid), stop, exited };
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
  port: number,
  packaged: boolean,
) {
  const processHost = spawn(node, [service, String(port)], {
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
  const ready = new Promise<void>((resolve, reject) => {
    processHost.once("error", reject);
    processHost.once("close", () => reject(new Error("Browser host failed to start.")));
    createInterface({ input: processHost.stdout }).once("line", (line) => {
      try {
        const { port } = JSON.parse(line);
        if (Number.isInteger(port) && port > 0 && port <= 65535) return resolve();
      } catch {
        /* Fail closed on malformed startup output. */
      }
      reject(new Error("Missing browser address."));
    });
  });
  const timer = setTimeout(() => processHost.kill(), 10000);
  try {
    await ready;
    return stop;
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// The browser can start or exit independently while the desktop keeps the same API socket.
async function browserOrigin(dataDir: string, apiPort: number, serverPid: number | undefined) {
  try {
    const info = JSON.parse(await readFile(join(dataDir, "web.json"), "utf8"));
    if (
      !serverPid ||
      info.serverPid !== serverPid ||
      info.apiPort !== apiPort ||
      !Number.isInteger(info.port) ||
      info.port <= 0 ||
      info.port > 65535 ||
      info.port === apiPort ||
      !Number.isInteger(info.pid) ||
      info.pid <= 0 ||
      info.pid === serverPid
    )
      return;
    process.kill(serverPid, 0);
    process.kill(info.pid, 0);
    return "http://127.0.0.1:" + info.port;
  } catch {
    // A missing, incomplete or stale browser descriptor does not affect API access.
    return;
  }
}

function connectionInfo(dataDir: string, port: number, token: string, pid: number | undefined) {
  return {
    endpoint: async () => ({
      url: "ws://127.0.0.1:" + port + "/client",
      token,
      browserOrigin: await browserOrigin(dataDir, port, pid),
    }),
    /** Where this app relays CDP for the native tabs it hosts. */
    hostUrl: "ws://127.0.0.1:" + port + "/browser/host?token=" + token,
  };
}
export async function existingServer(dataDir: string, packagedVersion?: string) {
  try {
    const { port, token, pid, serverVersion, protocolVersion }: RunningServer = JSON.parse(
      await readFile(join(dataDir, "running.json"), "utf8"),
    );
    if (!Number.isInteger(port) || !Number.isInteger(pid) || pid <= 0) return;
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
      return connectionInfo(dataDir, port, token, pid);
    }
  } catch {
    /* There is no active server for this profile. */
    return;
  }
  throw new Error(
    "This profile is open in an incompatible Tuki server. Close that server and reopen Tuki.",
  );
}

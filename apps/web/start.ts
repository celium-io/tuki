import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { LaunchEvent } from "@tuki/protocol";
import { onStop, serve } from "./host.ts";

const binary =
  process.env.TUKI_SERVER_BIN ||
  join(
    process.env.CARGO_TARGET_DIR || resolve(import.meta.dirname, "../../target"),
    "debug",
    process.platform === "win32" ? "tuki-server.exe" : "tuki-server",
  );
const external = Number(process.env.TUKI_REMOTE_PORT);
const child = spawn(binary, ["--standalone", "--exit-on-stdin-eof"], {
  stdio: ["pipe", "pipe", "inherit"],
  windowsHide: true,
  env: {
    ...process.env,
    NODE_V8_COVERAGE: undefined,
    TUKI_LAUNCHER_PID: String(process.pid),
    ...(Number.isInteger(external) && external > 0 && external <= 65535
      ? { TUKI_REMOTE_PORT: "auto" }
      : {}),
  },
});
let host: Awaited<ReturnType<typeof serve>> | undefined;
let stopped = false;
let monitor: NodeJS.Timeout | undefined;
async function stop() {
  if (stopped) return;
  stopped = true;
  clearInterval(monitor);
  process.stdin.pause();
  child.stdin.end();
  await host?.close?.();
}
onStop(() => void stop(), process.argv.includes("--exit-on-stdin-eof"));
const closed = new Promise<number | null>((done) => {
  child.once("error", () => done(1));
  child.once("close", done);
});
const timer = setTimeout(() => child.kill(), 15000);
child.once("close", () => clearTimeout(timer));
try {
  const lines = createInterface({ input: child.stdout });
  const first = await lines[Symbol.asyncIterator]().next();
  clearTimeout(timer);
  if (first.done) throw new Error("The server could not start.");
  const event: LaunchEvent = JSON.parse(first.value);
  if (event.event !== "standalone") throw new Error("Unexpected launch event.");
  const { profile, port, attached } = event;
  host = await serve(profile, join(import.meta.dirname, "dist"), port);
  if (stopped) await host.close?.();
  else {
    console.log(
      "Private Tuki link (grants access to this computer)\nhttp://127.0.0.1:" +
        host.port +
        "/#" +
        host.clientToken,
    );
    if (attached && host.close) {
      // A separately started API keeps its lifetime. Stop serving after it leaves.
      monitor = setInterval(async () => {
        const state = await readFile(join(profile, "running.json"), "utf8")
          .then(JSON.parse)
          .catch(() => null);
        if (state?.port !== port || state.clientToken !== host?.clientToken) return stop();
        try {
          process.kill(state.pid, 0);
        } catch {
          await stop();
        }
      }, 1000);
    } else {
      const code = await closed;
      if (code !== 0 && !stopped) process.exitCode = 1;
      await stop();
    }
  }
} catch {
  console.error("Could not start Tuki. Check the server, phone port and web build.");
  process.exitCode = 1;
  await stop();
}

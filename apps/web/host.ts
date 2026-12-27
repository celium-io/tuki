// This entry also runs with the packaged Node runtime, without the build toolchain.
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer, request, type IncomingMessage } from "node:http";
import { join } from "node:path";
import type { Socket } from "node:net";
import type { RunningServer } from "@tuki/protocol";

const loopback = "127.0.0.1";
const types = new Map([
  ["js", "text/javascript"],
  ["css", "text/css"],
  ["woff", "font/woff"],
  ["woff2", "font/woff2"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["webmanifest", "application/manifest+json"],
]);
function asset(path: string) {
  if (
    !/^\/(?:assets\/[a-zA-Z0-9_.-]+|manifest\.webmanifest|sw\.js|icon-(?:192|512)\.png)$/.test(path)
  )
    return;
  return types.get(path.slice(path.lastIndexOf(".") + 1));
}

// Keep the paired listener separate, including during an upgrade. It can only
// forward to the backend's restricted listener. Never forward arbitrary headers.
async function listen(dist: string, api: number, port: number, paired = false) {
  let temporary = false;
  const sockets = new Set<Socket>();
  async function indexPage() {
    const page = await readFile(join(dist, "index.html"), "utf8");
    if (paired) return page.replace("<html ", '<html data-paired="true" ');
    return temporary ? page.replace("<html ", '<html data-temporary-port="true" ') : page;
  }
  const server = createServer(async (req, res) => {
    const path = req.url?.split("?", 1)[0] ?? "";
    if (
      paired
        ? path === "/pair" && (req.method === "POST" || req.method === "DELETE")
        : /^\/visual\/[a-f0-9-]+$/.test(path) && req.method === "GET"
    ) {
      const upstream = request(
        {
          host: loopback,
          port: api,
          method: req.method,
          path,
          headers: paired
            ? {
                origin: req.headersDistinct.origin?.length === 1 ? req.headers.origin! : "",
                cookie: req.headers.cookie ?? "",
                "content-type": req.headers["content-type"] ?? "",
              }
            : {},
        },
        (response) => {
          res.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(res);
          response.on("error", () => res.destroy());
        },
      );
      upstream.on("error", () => {
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end();
      });
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
      return;
    }
    if (req.method === "GET" || req.method === "HEAD") {
      const index = path === "/" || path === "/index.html";
      const type = index ? "text/html; charset=utf-8" : asset(path);
      if (type) {
        const body = index
          ? await indexPage().catch(() => undefined)
          : await readFile(join(dist, path.slice(1))).catch(() => undefined);
        if (body) {
          res
            .writeHead(200, {
              "Content-Type": type,
              ...(index ? { "X-Tuki-Host": String(process.pid) } : {}),
              "Referrer-Policy": "no-referrer",
              "Content-Security-Policy": "frame-ancestors 'none'",
              "X-Content-Type-Options": "nosniff",
              "Cache-Control": "no-store",
            })
            .end(body);
          return;
        }
      }
    }
    res.writeHead(404).end();
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  server.on("upgrade", (req: IncomingMessage, socket, head) => {
    const path = req.url ?? "";
    const origin = req.headers.origin;
    // Linked hosts send no origin. Every browser does, so no web page can pass.
    const host = paired && path === "/host";
    const allowed = host
      ? origin === undefined
      : (path === "/client" || (!paired && /^\/browser\?token=[a-zA-Z0-9._~-]+$/.test(path))) &&
        !!origin &&
        req.headersDistinct.origin?.length === 1 &&
        (paired || origin === local);
    if (!allowed || req.method !== "GET" || req.headers.upgrade?.toLowerCase() !== "websocket") {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const proxy = request({
      host: loopback,
      port: api,
      path,
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        ...(host ? {} : { origin: paired ? origin : "http://127.0.0.1:" + api }),
        ...(paired && !host && req.headers.cookie ? { cookie: req.headers.cookie } : {}),
        "sec-websocket-key": req.headers["sec-websocket-key"] ?? "",
        "sec-websocket-version": req.headers["sec-websocket-version"] ?? "",
      },
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => proxy.destroy());
    proxy.on("error", () => socket.destroy());
    proxy.on("response", (response) => {
      response.resume();
      socket.end("HTTP/1.1 " + response.statusCode + " Rejected\r\nConnection: close\r\n\r\n");
    });
    proxy.on("upgrade", (response, remote, first) => {
      remote.on("error", () => socket.destroy());
      remote.on("close", () => socket.destroy());
      socket.on("close", () => remote.destroy());
      if (socket.destroyed) return remote.destroy();
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " +
          response.headers["sec-websocket-accept"] +
          "\r\n\r\n",
      );
      if (first.length) socket.write(first);
      if (head.length) remote.write(head);
      remote.pipe(socket).pipe(remote);
    });
    proxy.end();
  });
  try {
    server.listen(port, loopback);
    await once(server, "listening");
  } catch (error) {
    // A paired address is configured explicitly and must never move.
    const code = (error as NodeJS.ErrnoException).code;
    if (paired || !port || (code !== "EADDRINUSE" && code !== "EACCES")) throw error;
    temporary = true;
    server.listen(0, loopback);
    await once(server, "listening");
  }
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  const local = "http://127.0.0.1:" + address.port;
  return {
    port: address.port,
    close() {
      server.close();
      for (const s of sockets) s.destroy();
    },
  };
}

function validPort(port: number) {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

// The browser keeps local storage per origin. Remember only the port, separate
// from the live descriptor that disappears when the listener shuts down.
async function preferredPort(file: string) {
  try {
    const value = await readFile(file, "utf8");
    const port = Number(value);
    return validPort(port) && String(port) === value ? port : 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return 0;
  }
}

// Reserve an empty, separate file for the lifetime of the host. SQLite's
// single-writer lock is released by the OS even after an abrupt shutdown.
// Deleting a stale marker after reading it could delete another caller's claim.
function claim(profile: string) {
  const lock = new DatabaseSync(join(profile, "web.lock"));
  try {
    lock.exec("BEGIN IMMEDIATE");
    return lock;
  } catch (error) {
    lock.close();
    if ((error as { errcode?: number }).errcode !== 5) throw error; // SQLITE_BUSY
  }
}

export async function serve(
  profile: string,
  dist: string,
  expectedPort: number,
  optionalPhone = false,
) {
  const { pid, port, clientToken, remotePort, launcherPid }: RunningServer = JSON.parse(
    await readFile(join(profile, "running.json"), "utf8"),
  );
  if (
    !validPort(port) ||
    port !== expectedPort ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    typeof clientToken !== "string" ||
    !/^[a-zA-Z0-9._~-]+$/.test(clientToken)
  )
    throw new Error("Cannot attach to this profile.");
  const file = join(profile, "web.json");
  // Only the supervising launcher may claim this profile. An independent API
  // has no supervisor, so the first caller can host it.
  const supervisor = import.meta.main ? process.ppid : process.pid;
  const reuseOnly = launcherPid && launcherPid !== supervisor;
  let lock: DatabaseSync | undefined;
  for (let attempt = 0; ; ++attempt) {
    if (!reuseOnly) {
      lock = claim(profile);
      if (lock) break;
    }
    if (attempt === 40) throw new Error("The launcher has not finished starting.");
    await delay(50);
    try {
      const current = JSON.parse(await readFile(file, "utf8"));
      if (current.launcherPid !== launcherPid) continue;
      if (current.serverPid === pid && current.apiPort === port && validPort(current.port)) {
        process.kill(current.pid, 0);
        const response = await fetch("http://127.0.0.1:" + current.port + "/", {
          method: "HEAD",
          redirect: "error",
          signal: AbortSignal.timeout(1500),
        });
        if (response.headers.get("x-tuki-host") === String(current.pid))
          return { port: current.port as number, clientToken, close: undefined };
      }
    } catch {
      // The owner can still be publishing its address or shutting down.
    }
  }
  let local: Awaited<ReturnType<typeof listen>> | undefined;
  let remote: Awaited<ReturnType<typeof listen>> | undefined;
  const owner = lock;
  let closing: Promise<void> | undefined;
  function close() {
    if (!closing) {
      local?.close();
      remote?.close();
      closing = rm(file, { force: true }).finally(() => owner.close());
    }
    return closing;
  }
  try {
    await readFile(join(dist, "index.html"));
    const external = Number(process.env.TUKI_REMOTE_PORT);
    let phoneUnavailable = false;
    if (remotePort && validPort(remotePort) && validPort(external)) {
      try {
        if (remotePort === external) throw new Error("Phone port already reserved.");
        remote = await listen(dist, remotePort, external, true);
      } catch (error) {
        if (!optionalPhone) throw error;
        phoneUnavailable = true;
      }
    }
    const saved = join(profile, "web.port");
    const preferred = await preferredPort(saved);
    local = await listen(dist, port, preferred);
    if (!preferred) {
      const draft = saved + ".tmp";
      await writeFile(draft, String(local.port), { mode: 0o600 });
      await rename(draft, saved);
    }
    const descriptor = JSON.stringify({
      pid: process.pid,
      serverPid: pid,
      launcherPid,
      apiPort: port,
      port: local.port,
      phoneUnavailable,
    });
    await writeFile(file, descriptor, { mode: 0o600 });
    return { port: local.port, clientToken, close, phoneUnavailable };
  } catch (error) {
    await close();
    throw error;
  }
}

export function onStop(stop: () => void, stdin: boolean) {
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (stdin) process.stdin.resume().once("end", stop);
}

if (import.meta.main) {
  const host = await serve(
    process.env.TUKI_DATA_DIR!,
    join(import.meta.dirname, "dist"),
    Number(process.argv[2]),
    process.argv[3] === "--optional-phone",
  );
  process.stdout.write(
    JSON.stringify({ port: host.port, phoneUnavailable: host.phoneUnavailable }) + "\n",
  );
  if (host.close)
    onStop(() => {
      process.stdin.pause();
      void host.close?.();
    }, true);
}

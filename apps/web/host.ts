// This entry also runs with the packaged Node runtime, without the build toolchain.
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { access, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer, request, type IncomingMessage } from "node:http";
import { basename, join } from "node:path";
import type { Socket } from "node:net";
import type { RunningServer, RunningWebHost, WebHostReady } from "@tuki/protocol";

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
const publicFiles = ["manifest.webmanifest", "sw.js", "icon-192.png", "icon-512.png"];
function asset(dist: string, path: string) {
  const fixed = publicFiles.find((file) => path === "/" + file);
  const name = fixed ?? basename(path);
  if (
    !fixed &&
    (path !== "/assets/" + name || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.[a-z0-9]+$/.test(name))
  )
    return;
  const type = types.get(name.slice(name.lastIndexOf(".") + 1));
  if (!type) return;
  const file = fixed ? join(dist, fixed) : join(dist, "assets", name);
  // Vite's content hash is eight URL-safe characters. Keep stable names uncached.
  const immutable = !fixed && /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/.test(name);
  return { type, file, immutable };
}

// An omitted identity weight is a fallback when no requested encoding is available.
function encodings(header: string | undefined) {
  const weights = new Map<string, number>();
  for (const part of header?.toLowerCase().split(",") ?? []) {
    const [name, parameter, extra] = part.split(";", 3);
    const weight = parameter?.trim();
    if (
      extra !== undefined ||
      (weight !== undefined && !/^q=(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(weight))
    )
      continue;
    weights.set(name!.trim(), weight === undefined ? 1 : Number(weight.slice(2)));
  }
  const all = weights.get("*");
  const choices = [
    { name: "br", suffix: ".br", q: weights.get("br") ?? all ?? 0 },
    { name: "gzip", suffix: ".gz", q: weights.get("gzip") ?? all ?? 0 },
    {
      name: "identity",
      suffix: "",
      q: weights.get("identity") ?? (all === 0 ? 0 : Number.MIN_VALUE),
    },
  ];
  return choices.filter((c) => c.q > 0).sort((a, b) => b.q - a.q);
}

// Keep the paired listener separate, including during an upgrade. It can only
// forward to the backend's restricted listener. Never forward arbitrary headers.
async function listen(dist: string, api: number, port: number, paired = false) {
  const instanceId = crypto.randomUUID();
  let temporary = false;
  const sockets = new Set<Socket>();
  async function indexPage(file: string) {
    const page = await readFile(file, "utf8");
    if (paired) return page.replace("<html ", '<html data-paired="true" ');
    return temporary ? page.replace("<html ", '<html data-temporary-port="true" ') : page;
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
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
          res.writeHead(response.statusCode ?? 502, {
            ...response.headers,
            "cache-control": "no-store",
          });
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
      const resource = index
        ? { type: "text/html; charset=utf-8", file: join(dist, "index.html"), immutable: false }
        : asset(dist, path);
      if (resource) {
        const { type, file, immutable } = resource;
        const compressible = immutable && /\.(?:js|css|svg)$/.test(path);
        let body: Buffer | string | undefined;
        if (compressible) {
          res.setHeader("Vary", "Accept-Encoding");
          for (const coding of encodings(req.headers["accept-encoding"])) {
            body = await readFile(file + coding.suffix).catch(() => undefined);
            if (body) {
              if (coding.suffix) res.setHeader("Content-Encoding", coding.name);
              break;
            }
          }
          if (
            !body &&
            (await access(file).then(
              () => true,
              () => false,
            ))
          ) {
            res.writeHead(406).end();
            return;
          }
        } else
          body = index
            ? await indexPage(file).catch(() => undefined)
            : await readFile(file).catch(() => undefined);
        if (body) {
          res
            .writeHead(200, {
              "Content-Type": type,
              ...(index ? { "X-Tuki-Host": String(process.pid) } : {}),
              ...(index && !paired ? { "X-Tuki-Instance": instanceId } : {}),
              "Referrer-Policy": "no-referrer",
              "Content-Security-Policy": "frame-ancestors 'none'",
              "X-Content-Type-Options": "nosniff",
              "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-store",
              "Content-Length": Buffer.byteLength(body),
            })
            .end(req.method === "HEAD" ? undefined : body);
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
    instanceId,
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

function live(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

export async function discoverWebHost(file: string, api: RunningServer) {
  try {
    const host: RunningWebHost = JSON.parse(await readFile(file, "utf8"));
    if (
      host.serverPid !== api.pid ||
      host.apiPort !== api.port ||
      (host.launcherPid ?? null) !== (api.launcherPid ?? null) ||
      !validPort(host.port) ||
      host.port === api.port ||
      host.pid === api.pid ||
      !live(host.pid) ||
      typeof host.phoneUnavailable !== "boolean" ||
      (host.instanceId != null && !host.instanceId)
    )
      return;
    const response = await fetch("http://127.0.0.1:" + host.port + "/", {
      method: "HEAD",
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    if (
      response.ok &&
      response.headers.get("x-tuki-host") === String(host.pid) &&
      response.headers.get("x-tuki-instance") === (host.instanceId ?? null)
    )
      return host;
  } catch {
    // The owner can still be publishing its address or shutting down.
  }
}

export async function serve(
  profile: string,
  dist: string,
  expectedPort: number,
  optionalPhone = false,
  expectedPid?: number,
) {
  const running = join(profile, "running.json");
  const original = await readFile(running, "utf8");
  const api: RunningServer = JSON.parse(original);
  const { pid, port, clientToken, remotePort, launcherPid } = api;
  if (
    !validPort(port) ||
    port !== expectedPort ||
    (expectedPid !== undefined && (pid !== expectedPid || launcherPid !== process.pid)) ||
    pid === process.pid ||
    typeof clientToken !== "string" ||
    !/^[a-zA-Z0-9._~-]+$/.test(clientToken)
  )
    throw new Error("Cannot attach to this profile.");
  function checkProcesses() {
    if (!live(pid) || (launcherPid != null && !live(launcherPid)))
      throw new Error("Cannot attach to this profile.");
  }
  checkProcesses();
  async function checkOwner() {
    if ((await readFile(running, "utf8")) !== original)
      throw new Error("The server changed while opening this profile.");
    checkProcesses();
  }
  const file = join(profile, "web.json");
  // Only the supervising launcher may claim this profile. An independent API
  // has no supervisor, so the first caller can host it.
  const supervisor = import.meta.main ? process.ppid : process.pid;
  const reuseOnly = launcherPid && launcherPid !== supervisor;
  let lock: DatabaseSync | undefined;
  const deadline = Date.now() + 2500;
  for (;;) {
    if (!reuseOnly) {
      lock = claim(profile);
      if (lock) break;
    }
    if (Date.now() >= deadline) throw new Error("The launcher has not finished starting.");
    await delay(50);
    const current = await discoverWebHost(file, api);
    if (current) {
      await checkOwner();
      return {
        port: current.port,
        phoneUnavailable: current.phoneUnavailable,
        clientToken,
        close: undefined,
      };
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
    await checkOwner();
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
    const descriptor: RunningWebHost = {
      pid: process.pid,
      serverPid: pid,
      launcherPid,
      apiPort: port,
      port: local.port,
      instanceId: local.instanceId,
      phoneUnavailable,
    };
    await checkOwner();
    await writeFile(file, JSON.stringify(descriptor), { mode: 0o600 });
    return { port: local.port, clientToken, close, checkOwner, phoneUnavailable };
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
    JSON.stringify({
      port: host.port,
      phoneUnavailable: host.phoneUnavailable,
    } satisfies WebHostReady) + "\n",
  );
  if (host.close)
    onStop(() => {
      process.stdin.pause();
      void host.close?.();
    }, true);
}

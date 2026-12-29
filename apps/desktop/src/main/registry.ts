import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import {
  chmod,
  lstat,
  writeFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { parse } from "semver";
import { z } from "zod";
import { providerIdForRelease } from "@tuki/client/shared/agentRegistry";
import { newerRelease, stableVersion } from "@tuki/client/shared/agentVersions";

const exec = promisify(execFile);
const windows = process.platform === "win32";
export const platform =
  (windows ? "windows" : process.platform) +
  "-" +
  ({ x64: "x86_64", arm64: "aarch64" }[process.arch as string] ?? process.arch);
export const registryUrl = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const argument = z
  .string()
  .max(4096)
  .regex(/^[^\0\r\n]*$/);
const options = z.object({
  args: z.array(argument).max(64).default([]),
  env: z.record(z.string().regex(/^[A-Z][A-Z0-9_]+$/), argument).default({}),
});
const binary = options.extend({
  archive: z.url({ protocol: /^https$/ }),
  cmd: argument.min(1),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
});
const pkg = options.extend({
  package: z.string().regex(/^(@[\w.-]+\/)?[\w][\w.-]*(@|==)[\w.+-]+$/),
});
const entry = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
  name: argument.min(1).max(100),
  version: argument.min(1).max(100),
  description: z.string().default(""),
  distribution: z.object({
    binary: z.record(z.string(), z.unknown()).optional(),
    npx: pkg.optional(),
    uvx: pkg.optional(),
  }),
});
export function catalog(data: unknown) {
  const agents = z.object({ agents: z.array(z.unknown()).max(2000) }).parse(data).agents;
  return agents.flatMap((raw) => {
    const result = entry.safeParse(raw);
    if (!result.success) return [];
    const { distribution, ...info } = result.data;
    const build = binary.safeParse(distribution.binary?.[platform]).data;
    const npm =
      distribution.npx && npmPackage(distribution.npx.package) ? distribution.npx : undefined;
    const source = build?.archive ?? npm?.package ?? distribution.uvx?.package;
    const kind = build ? "binary" : npm ? "npm" : distribution.uvx ? "uvx" : "unsupported";
    const spec = build ?? npm ?? distribution.uvx;
    // pi-acp delegates to Pi. Keep its runtime private to this install.
    const runtime =
      info.id === "pi-acp" && kind === "npm" ? "@earendil-works/pi-coding-agent@1.10.0" : undefined;
    return [{ ...info, source, kind, spec, build, runtime }];
  });
}
export type Agent = ReturnType<typeof catalog>[number];

export function inside(root: string, name: string) {
  const path = resolve(root, name);
  const rel = relative(root, path);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
    throw new Error("Agent executable must be inside its installation directory.");
  return path;
}
export async function executable(name: string) {
  for (const dir of process.env.PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(dir)) continue;
    const path = join(dir, name + (windows ? ".exe" : ""));
    if (
      await stat(path).then(
        (s) => s.isFile(),
        () => false,
      )
    )
      return realpath(path);
  }
  throw new Error("Install " + name + " on PATH and restart Tuki.");
}

export type ReportInstall = (progress: import("@tuki/client/shared/view").InstallProgress) => void;

async function download(build: z.infer<typeof binary>, root: string, report?: ReportInstall) {
  report?.({ stage: "Downloading" });
  const res = await fetch(build.archive, { signal: AbortSignal.timeout(240000) });
  if (!res.ok || !res.body || !res.url.startsWith("https://"))
    throw new Error("Agent download failed (" + res.status + ").");
  const file = join(root, "download");
  const hash = createHash("sha256");
  const size = !res.headers.get("content-encoding") && Number(res.headers.get("content-length"));
  let last = -1;
  let bytes = 0;
  await pipeline(
    async function* () {
      for await (const part of res.body!) {
        bytes += part.length;
        if (bytes > 1024 ** 3) throw new Error("Agent download exceeds 1 GiB.");
        if (size && size > 0 && bytes <= size) {
          const percent = Math.floor((100 * bytes) / size);
          if (percent !== last) report?.({ stage: "Downloading", percent });
          last = percent;
        }
        hash.update(part);
        yield part;
      }
    },
    createWriteStream(file, { flags: "wx" }),
  );
  if (build.sha256 && hash.digest("hex") !== build.sha256.toLowerCase())
    throw new Error("Agent checksum mismatch. Nothing installed.");
  report?.({ stage: "Installing" });
  const target = inside(root, build.cmd);
  const path = new URL(build.archive).pathname;
  if (/\.(zip|tar\.gz|tgz|tar\.xz|tar\.bz2|tar\.zst)$/i.test(path)) {
    // bsdtar (Windows and macOS) handles zip as well as tar archives.
    const unzip = process.platform === "linux" && /\.zip$/i.test(path);
    await exec(await executable(unzip ? "unzip" : "tar"), unzip ? ["-q", file] : ["-xf", file], {
      cwd: root,
      windowsHide: true,
      timeout: 120000,
    });
    await rm(file);
  } else {
    await mkdir(dirname(target), { recursive: true });
    await rename(file, target);
  }
  const installed = inside(await realpath(root), await realpath(target));
  if (!(await stat(installed)).isFile()) throw new Error("Missing agent executable.");
  if (!windows) await chmod(installed, 0o755);
  return installed;
}

export type NpmRuntime = { node: string; npm: string };

function npmPackage(spec: string) {
  const at = spec.lastIndexOf("@");
  const name = spec.slice(0, at);
  const version = spec.slice(at + 1);
  const parsed = parse(version);
  if (
    at < 1 ||
    !/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) ||
    !parsed ||
    parsed.version + (parsed.build.length ? "+" + parsed.build.join(".") : "") !== version
  )
    return;
  return { name, version };
}

export async function npmExecutable(root: string, name: string, version: string) {
  const folder = join(await realpath(root), "node_modules", name);
  if ((await realpath(folder)) !== folder) throw new Error("Invalid npm package directory.");
  const manifest = join(folder, "package.json");
  if (!(await lstat(manifest)).isFile()) throw new Error("Invalid npm manifest.");
  const pkg = JSON.parse(await readFile(manifest, "utf8"));
  if (pkg.name !== name || pkg.version !== version)
    throw new Error("Installed package identity mismatch.");
  const { bin } = pkg;
  let target: unknown = bin;
  if (bin && typeof bin === "object" && !Array.isArray(bin)) {
    const command = name.split("/").at(-1)!;
    const files = new Set(Object.values(bin));
    target = Object.hasOwn(bin, command)
      ? bin[command]
      : files.size === 1
        ? [...files][0]
        : undefined;
  }
  if (
    typeof target !== "string" ||
    isAbsolute(target) ||
    target.includes("\\") ||
    target.includes(":") ||
    target.split("/").includes("..")
  )
    throw new Error("Expected a single adapter executable inside the package.");
  const path = inside(folder, await realpath(inside(folder, target)));
  if (!(await stat(path)).isFile()) throw new Error("Invalid adapter executable.");
  return path;
}

async function npmInstall(spec: string, root: string, runtime?: string, packaged?: NpmRuntime) {
  const pin = npmPackage(spec);
  if (!pin) throw new Error("Expected an npm package name and exact version.");
  const node = packaged?.node ?? (await executable("node"));
  const npm =
    packaged?.npm ??
    (windows ? join(dirname(node), "node_modules/npm/bin/npm-cli.js") : join(dirname(node), "npm"));
  await exec(
    node,
    [
      npm,
      "install",
      "--prefix",
      root,
      "--no-audit",
      "--no-fund",
      "--omit=dev",
      spec,
      ...(runtime ? [runtime] : []),
    ],
    {
      cwd: root,
      timeout: 240000,
      windowsHide: true,
      env: packaged && {
        ...process.env,
        PATH: [dirname(node), process.env.PATH].filter(Boolean).join(delimiter),
      },
    },
  );
  const path = await npmExecutable(root, pin.name, pin.version);
  // Resolve the runtime at launch so an app replacement never strands the installed script.
  return path.endsWith(".exe") ? [path] : [packaged ? "tuki:node" : node, path];
}

export async function install(
  agent: Agent,
  base: string,
  packaged?: NpmRuntime,
  report?: ReportInstall,
) {
  const { spec, build, source, kind } = agent;
  if (!spec || !source) throw new Error("No distribution for " + platform);
  if (!build) report?.({ stage: "Installing" });
  const env = { ...spec.env };
  if (kind === "uvx")
    return { command: [await executable("uvx"), source.replace("@", "=="), ...spec.args], env };
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, agent.id + "-"));
  try {
    const command = build
      ? [await download(build, root, report)]
      : await npmInstall(source, root, agent.runtime, packaged);
    if (agent.runtime)
      env.PI_ACP_PI_COMMAND = join(root, "node_modules", ".bin", windows ? "pi.cmd" : "pi");
    return { command: [...command, ...spec.args], env };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

// Version changes are the only automatic change. A package rename, new
// publisher URL, launch flag, environment override or runtime needs review.
export function updateScope(agent: Agent) {
  const { source, version, spec, kind, build, name, id, runtime } = agent;
  if (!source || !spec || !stableVersion(version)) return;
  let origin;
  if (build) {
    const url = new URL(source);
    if (!build.sha256 || url.search || url.hash || url.username || url.password) return;
    const path = url.pathname.split("/");
    const publisher = path.splice(0, 3).join("/");
    if (!path.join("/").includes(version)) return;
    origin = url.origin + publisher + "/" + path.join("/").replaceAll(version, "{version}");
  } else {
    const suffix = (source.includes("==") ? "==" : "@") + version;
    if (!source.endsWith(suffix)) return;
    origin = source.slice(0, -suffix.length);
  }
  return createHash("sha256")
    .update(JSON.stringify([id, name, kind, origin, build?.cmd, spec.args, spec.env, runtime]))
    .digest("hex");
}

const record = z.object({
  installId: z.uuid(),
  id: z.string().regex(/^(claude|codex|registry-[a-z0-9][a-z0-9-]{0,79})$/),
  name: z.string(),
  version: z.string(),
  scope: z.string().optional(),
  cli: argument.refine(isAbsolute).optional(),
  automatic: z.boolean(),
});

export async function installed(base: string, installId: string) {
  const key = z.uuid().parse(installId);
  const root = join(base, key);
  const file = join(root, "install.json");
  if (
    !(await lstat(base)).isDirectory() ||
    !(await lstat(root)).isDirectory() ||
    !(await lstat(file)).isFile() ||
    (await realpath(root)) !== join(await realpath(base), key)
  )
    throw new Error("Invalid installation folder.");
  const metadata = record.parse(JSON.parse(await readFile(file, "utf8")));
  if (metadata.installId !== key) throw new Error("Installation changed.");
  return metadata;
}

export async function setAutomatic(base: string, installId: string, enabled: boolean) {
  const metadata = await installed(base, installId);
  if (!metadata.scope) throw new Error("Review this source manually for each update.");
  const dir = join(base, metadata.installId);
  const temp = join(dir, randomUUID());
  await writeFile(temp, JSON.stringify({ ...metadata, automatic: enabled }), { flag: "wx" });
  await rename(temp, join(dir, "install.json"));
}

export function cliEnvironment(id: string, cli?: string): Record<string, string> {
  if (id === "claude" && cli) return { CLAUDE_CODE_EXECUTABLE: cli };
  if (id === "codex" && cli) return { CODEX_PATH: cli };
  return {};
}

export async function managedInstall(
  base: string,
  agent: Agent,
  previous?: string,
  packaged?: NpmRuntime,
  id = providerIdForRelease(agent.id),
  cli?: string,
  report?: ReportInstall,
) {
  const { name, version } = agent;
  if (id !== providerIdForRelease(agent.id) && id !== "registry-" + agent.id)
    throw new Error("Choose the matching provider for this release.");
  const scope = updateScope(agent);
  async function checkGrant() {
    if (previous === undefined) return;
    const prior = await installed(base, previous);
    if (
      !prior.automatic ||
      prior.id !== id ||
      prior.cli !== cli ||
      !scope ||
      prior.scope !== scope ||
      !stableVersion(prior.version) ||
      !newerRelease(prior.version, version)
    ) {
      throw new Error("This release needs manual review.");
    }
  }
  await checkGrant();
  const installId = randomUUID();
  const dir = join(base, installId);
  await mkdir(base, { recursive: true });
  if (!(await lstat(base)).isDirectory()) throw new Error("Invalid installation directory.");
  await mkdir(dir);
  try {
    const config = await install(agent, dir, packaged, report);
    await checkGrant();
    Object.assign(config.env, cliEnvironment(id, cli));
    const metadata = { installId, id, name, version, scope, cli, automatic: !!previous };
    await writeFile(join(dir, "install.json"), JSON.stringify(metadata), { flag: "wx" });
    return { id, agent: { ...config, name, version, installId, enabled: true } };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeNotices } from "../../libs/packaging/notices.ts";
import { copyModules, exe, node, npm, release, windows } from "../../libs/packaging/index.ts";

const version =
  process.env.TUKI_VERSION ??
  JSON.parse(
    execFileSync("cargo", ["metadata", "--no-deps", "--format-version=1"], { encoding: "utf8" }),
  ).packages.find((p: { name: string }) => p.name === "tuki-cli").version;
const { server, program, target } = release(version, true);
const info = { version, platform: process.platform, arch: process.arch };
using stage = mkdtempDisposableSync(join(tmpdir(), "tuki-cli-"));
const root = stage.path;
for (const [from, to] of [
  [program, "tuki" + exe],
  [server, "server/tuki-server" + exe],
  [process.execPath, "runtime/node" + exe],
  [join(node, windows ? "LICENSE" : "../LICENSE"), "runtime/LICENSE"],
  ["../web/host.ts", "web/host.ts"],
  ["../web/dist", "web/dist"],
] as const)
  cpSync(from, join(root, to), { recursive: true });
writeNotices(root, target, false);
copyModules(npm, join(root, "runtime/node_modules/npm"));
writeFileSync(join(root, "tuki-cli.json"), JSON.stringify(info));
writeFileSync(join(root, "tuki-cli.lock"), "");
if (!windows)
  for (const name of ["tuki", "runtime/node", "server/tuki-server"])
    chmodSync(join(root, name), 0o755);
mkdirSync("out", { recursive: true });
const archive = resolve("out", `Tuki-CLI-${version}-${process.platform}-${process.arch}.zip`);
rmSync(archive, { force: true });
const names = readdirSync(root);
execFileSync(
  // Git Bash puts GNU tar first, which cannot write ZIP files or C: paths.
  windows ? join(process.env.SystemRoot!, "System32/tar.exe") : "zip",
  windows ? ["-a", "-cf", archive, ...names] : ["-qr", archive, ...names],
  { cwd: root, stdio: "inherit" },
);
console.log(archive);

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, lstatSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

// Each installer is built natively on its own platform. Node's hash is the
// binary inside the official v26.12.1 archive for that platform.
type BuildHost = { rust: string; node: string };
const hosts: Record<string, BuildHost> = {
  "win32-x64": {
    rust: "x86_64-pc-windows-msvc",
    node: "1c63f1417e2e26d83ca9a9ec1d548524ab1305bc7209d90ebca56257ff0d84ed",
  },
  "darwin-arm64": {
    rust: "aarch64-apple-darwin",
    node: "06eb3f5762c2b6890e99d03f931bf01d9b20fd341dec1a8c1ef5c1809e66102b",
  },
  "linux-x64": {
    rust: "x86_64-unknown-linux-gnu",
    node: "08f12d42fb304468e8ee86247fe686aae5b225836ea65e9d6566c11ae6ba2e8e",
  },
};
const host = hosts[process.platform + "-" + process.arch];
assert(host, "Build on Windows x64, macOS arm64 or Linux x64");
export const windows = process.platform === "win32";
export const exe = windows ? ".exe" : "";
const root = resolve("../..");
export const node = dirname(process.execPath);
export const npm = join(node, windows ? "node_modules/npm" : "../lib/node_modules/npm");
const require = createRequire(import.meta.url);
// Use only the pinned official distribution installed by Moon, never a user npm prefix.
assert.equal(process.versions.node, "26.12.1");
assert.equal(require(join(npm, "package.json")).version, "11.20.0");
assert.equal(
  createHash("sha256").update(readFileSync(process.execPath)).digest("hex"),
  host.node,
  "Unexpected Node executable",
);

export function release(version: string, cli = false) {
  assert(host);
  assert.match(version, /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/, "Invalid TUKI_VERSION");

  const target = resolve(root, process.env.CARGO_TARGET_DIR || "target");
  // Keep build scripts and proc macros on the host. The shipped Windows server must
  // start even when the Visual C++ Redistributable has never been installed.
  const remap = [homedir() + "=/build", root + "=/tuki"];
  // Build the server with the same feature graph for either distribution.
  // Cargo can then reuse it whichever packager runs second.
  for (const pkg of cli ? ["tuki-cli", "tuki-server"] : ["tuki-server"]) {
    execFileSync("cargo", ["build", "--release", "--locked", "--target", host.rust, "-p", pkg], {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        CARGO_TARGET_DIR: target,
        TUKI_BUILD_VERSION: version,
        // The native TLS library uses the C compiler's __FILE__, outside rustc's path remapping.
        ...(windows
          ? {
              CC_SHELL_ESCAPED_FLAGS: "1",
              AWS_LC_SYS_CFLAGS: "'/d1trimfile:" + homedir().replaceAll("'", "'\\''") + "\\'",
            }
          : { AWS_LC_SYS_CFLAGS: remap.map((map) => "-ffile-prefix-map=" + map).join(" ") }),
        CARGO_ENCODED_RUSTFLAGS: [
          ...(windows ? ["-Ctarget-feature=+crt-static"] : []),
          ...remap.map((map) => "--remap-path-prefix=" + map),
        ].join("\x1f"),
      },
    });
  }
  const server = join(target, host.rust, "release/tuki-server" + exe);
  const program = join(target, host.rust, "release/tuki" + exe);
  for (const file of cli ? [program, server] : [server]) {
    const binary = readFileSync(file);
    assert(
      !windows || !binary.toString("latin1").match(/vcruntime\d+(_\d+)?\.dll/i),
      "Binary needs the Visual C++ Redistributable",
    );
    for (const prefix of [root, homedir()]) {
      for (const path of [prefix, prefix.replaceAll("\\", "/")]) {
        for (const encoding of ["utf8", "utf16le"] as const) {
          assert(
            !binary.includes(Buffer.from(path, encoding)),
            "Binary contains a local build path",
          );
        }
      }
    }
  }
  return { server, program, target: host.rust };
}

// electron-builder's regular resource filters skip nested node_modules. Copy
// the complete trees, without pnpm's machine-local state or executable shims.
export function copyModules(from: string, to: string) {
  cpSync(from, to, {
    recursive: true,
    filter(path) {
      const name = basename(path);
      if (name.startsWith(".pnpm") || [".modules.yaml", ".npmrc", ".bin"].includes(name))
        return false;
      assert(!lstatSync(path).isSymbolicLink(), "Unexpected link in " + path);
      return true;
    },
  });
}

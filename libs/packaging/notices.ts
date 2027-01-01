import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const text = (file: string) => readFileSync(file, "utf8").trim();
const run = (program: string, args: string[]) =>
  execFileSync(program, args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function licenses(path: string) {
  const files = readdirSync(path, { withFileTypes: true }).filter(
    (f) =>
      f.isFile() && /^(licen[cs]e|unlicense|copying|copyright|notice)(?:$|[._-])/i.test(f.name),
  );
  return files.map((f) => text(join(path, f.name))).join("\n");
}

interface Module {
  path: string;
  dependencies?: Record<string, Module>;
  optionalDependencies?: Record<string, Module>;
}
interface Crate {
  name: string;
  version: string;
  source: string | null;
  repository: string | null;
  manifest_path: string;
  license: string;
}

// Some npm and crates.io archives omit their repository's MIT text.
function mitOwner(name: string, id: string, repository?: string | null) {
  if (repository === "https://github.com/oconnor663/blake2_simd" && id === "blake2b_simd 1.0.5")
    return "2018 Jack O'Connor";
  if (
    repository === "https://github.com/madsmtm/objc2" &&
    ["objc2 0.6.5", "objc2-encode 4.1.0", "objc2-foundation 0.3.2"].includes(id)
  )
    return "Mads Marquart and the objc2 contributors";
  if (id === "lazy-val 1.0.5") return "Vladimir Krivosheev";
  if (name.startsWith("@radix-ui/")) return "2022 WorkOS";
  if (name === "@excalidraw/excalidraw") return "2020 Excalidraw";
  if (name === "ts-rs") return "2020 Aleph Alpha GmbH";
  if (name === "vsimd" || name === "uuid-simd") return "2021 Nugine";
  if (["jsonschema-graph", "jsonschema-value", "jsonschema-regex"].includes(name))
    return "2020-2026 Dmitry Dygalo";
}

export function writeNotices(folder: string, target: string, desktop: boolean) {
  const apache = join(root, "LICENSE");
  copyFileSync(apache, join(folder, "LICENSE"));
  const entries = new Map<string, string>();
  const mit = text(join(root, "libs/client/node_modules/react/LICENSE"));
  function add(
    name: string,
    version: string,
    path: string,
    license: string,
    repository?: string | null,
  ) {
    const id = name + " " + version;
    if (entries.has(id)) return;
    let body = licenses(path);
    if (!body && license === "MIT") {
      const owner = mitOwner(name, id, repository);
      if (owner) {
        assert.match(mit, /Copyright \(c\) Meta Platforms, Inc\. and affiliates\./);
        body = mit.replace("Meta Platforms, Inc. and affiliates.", owner);
      }
    }
    if (!body && license.split(" OR ").includes("Apache-2.0")) body = text(apache);
    assert(body, "Missing third-party license for " + id);
    if (name === "option-ext")
      body +=
        "\nUnmodified MPL-2.0 source: https://crates.io/api/v1/crates/option-ext/" +
        version +
        "/download";
    entries.set(id, body);
  }
  const seen = new Set<string>();
  function visit(item: Module) {
    if (seen.has(item.path)) return;
    seen.add(item.path);
    const { name, version, license, optionalDependencies } = JSON.parse(
      text(join(item.path, "package.json")),
    );
    if (!name.startsWith("@tuki/")) add(name, version, item.path, license);
    for (const [dependency, dep] of Object.entries({
      ...item.dependencies,
      ...item.optionalDependencies,
    })) {
      // Both clients render PDFs in the browser. pnpm also lists the Node-only
      // canvas backend and its native binaries for platforms it did not install.
      if (
        name === "pdfjs-dist" &&
        dependency === "@napi-rs/canvas" &&
        optionalDependencies?.[dependency]
      )
        continue;
      // pnpm lists Windows speech packages even when it skipped installation.
      // The Windows packager copies these trees with their own notices.
      if (
        name === "@tuki/desktop" &&
        (dependency === "sherpa-onnx-node" ||
          dependency === "@fugood/node-whisper-win32-x64-vulkan")
      )
        continue;
      visit(dep);
    }
  }
  const projects: Module[] = JSON.parse(
    run("pnpm", [
      "--filter",
      "@tuki/client",
      "--filter",
      "@tuki/web",
      ...(desktop ? ["--filter", "@tuki/desktop"] : []),
      "list",
      "--prod",
      "--depth",
      "Infinity",
      "--json",
    ]),
  );
  for (const project of projects) visit(project);

  const { packages }: { packages: Crate[] } = JSON.parse(
    run("cargo", ["metadata", "--locked", "--format-version", "1", "--filter-platform", target]),
  );
  const runtime = new Set(
    run("cargo", [
      "tree",
      "--locked",
      "--target",
      target,
      "--prefix",
      "none",
      "-e",
      "normal",
      "-p",
      "tuki-server",
      ...(desktop ? [] : ["-p", "tuki-cli"]),
    ]).split(/\r?\n/),
  );
  for (const crate of packages) {
    if (crate.source && runtime.has(crate.name + " v" + crate.version))
      add(crate.name, crate.version, dirname(crate.manifest_path), crate.license, crate.repository);
  }
  for (const name of [
    "react",
    "@fontsource-variable/inter",
    "@fontsource-variable/jetbrains-mono",
    "option-ext",
    "tokio",
  ])
    assert(
      [...entries.keys()].some((key) => key.startsWith(name + " ")),
      "Missing notices for " + name,
    );
  const notes = [
    "Node.js and npm licenses are in runtime/LICENSE and runtime/node_modules/npm/LICENSE.",
  ];
  if (desktop)
    notes.push(
      "This app uses the replaceable FFmpeg shared library under LGPL 2.1 or later. See LICENSES.chromium.html for terms. Get FFmpeg-source.tar.gz from the matching nightly at https://github.com/celium-io/tuki/releases or the nightly-source artifact in the same GitHub Actions run.",
    );
  for (const id of [...entries.keys()].sort()) notes.push(id + "\n" + entries.get(id));
  writeFileSync(join(folder, "runtime/THIRD-PARTY-NOTICES.txt"), notes.join("\n\n"));
}

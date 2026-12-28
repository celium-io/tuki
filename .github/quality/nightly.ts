import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  lstatSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { packageAffected } from "./plan.ts";
import { parseTitle } from "./title.ts";

const nightly = /^v\d+\.\d+\.\d+-nightly\.\d{8}\.\d+(?:\.\d+)?$/;

type Gh = (...args: string[]) => string;
interface Release {
  draft: boolean;
  prerelease: boolean;
  tag_name: string;
  published_at: string;
  target_commitish: string;
}

export function plan(base: string, run: string, attempt: string, date: string) {
  const version = base + "-nightly." + date + "." + run + (attempt === "1" ? "" : "." + attempt);
  assert.match("v" + version, nightly);
  return version;
}

function published(gh: Gh) {
  const pages: Release[][] = JSON.parse(
    gh("api", "repos/{owner}/{repo}/releases?per_page=100", "--paginate", "--slurp"),
  );
  return pages
    .flat()
    .filter((r) => !r.draft && r.prerelease && nightly.test(r.tag_name))
    .sort((a, b) => b.published_at.localeCompare(a.published_at));
}

export function shouldPublish(requested: boolean, sha: string, gh: Gh, cwd = process.cwd()) {
  if (!requested) return false;
  const releases = published(gh);
  if (releases.some((r) => r.target_commitish === sha)) return false;
  const latest = releases[0];
  if (!latest) return true;
  const affected = packageAffected(latest.target_commitish, sha, cwd);
  if (import.meta.main) console.log("Package changes since", latest.tag_name, affected);
  return affected;
}

export function installers(dir: string, version: string, platform?: NodeJS.Platform, cliDir = dir) {
  assert.match("v" + version, nightly);
  const prefix = "Tuki-" + version;
  const cli = "Tuki-CLI-" + version + "-";
  const targets = {
    win32: [
      "Tuki-Setup-" + version + "-x64.exe",
      "Tuki-Setup-" + version + "-x64.exe.blockmap",
      cli + "win32-x64.zip",
    ],
    darwin: [prefix + "-mac-arm64.dmg", prefix + "-mac-arm64.zip", cli + "darwin-arm64.zip"],
    linux: [prefix + "-linux-amd64.deb", prefix + "-linux-x86_64.AppImage", cli + "linux-x64.zip"],
  };
  assert.ok(
    !platform || platform === "win32" || platform === "darwin" || platform === "linux",
    "Unsupported nightly platform",
  );
  const files = platform
    ? targets[platform]
    : [...Object.values(targets).flat(), "FFmpeg-source.tar.gz"].sort();
  if (!platform)
    assert.deepEqual(
      readdirSync(dir).sort(),
      files,
      "Expected nightly downloads and FFmpeg source",
    );
  for (const file of files) {
    const info = lstatSync(join(file.startsWith(cli) ? cliDir : dir, file));
    assert.ok(info.isFile() && info.size > 0, "Invalid download: " + file);
  }
  return files;
}

export function assets(dir: string, cliDir: string, version: string, platform: NodeJS.Platform) {
  // Keep a single upload root so download-artifact merges the three jobs into a flat directory.
  return installers(dir, version, platform, cliDir).map((file) => {
    if (file.startsWith("Tuki-CLI-")) copyFileSync(join(cliDir, file), join(dir, file));
    return dir + "/" + file;
  });
}

function signUpdate(dir: string, version: string, files: string[], key: KeyObject) {
  const downloads = files
    .filter((name) => name.endsWith(".exe") || name.endsWith(".AppImage"))
    .map((name) => {
      const bytes = readFileSync(join(dir, name));
      const size = bytes.length;
      const blockMapSize = name.endsWith(".AppImage") ? bytes.readUInt32BE(size - 4) : undefined;
      if (blockMapSize !== undefined)
        assert.ok(blockMapSize > 0 && blockMapSize < size - 4, "Invalid AppImage block map");
      return {
        url: name,
        size,
        sha512: createHash("sha512").update(bytes).digest("base64"),
        blockMapSize,
      };
    });
  assert.equal(downloads.length, 2);
  const payload = JSON.stringify({ version, downloads });
  const signature = sign(null, Buffer.from(payload), key).toString("base64");
  writeFileSync(join(dir, "nightly.json"), JSON.stringify({ payload, signature }), { flag: "wx" });
}

interface Comparison {
  html_url: string;
  commits: { commit: { message: string } }[];
}

export function changelog(previous: string, sha: string, gh: Gh) {
  const pages: Comparison[] = JSON.parse(
    gh(
      "api",
      "repos/{owner}/{repo}/compare/" + previous + "..." + sha + "?per_page=100",
      "--paginate",
      "--slurp",
    ),
  );
  assert.ok(pages[0], "Missing comparison with the previous nightly");
  const sections = {
    "Breaking changes": [] as string[],
    New: [] as string[],
    Improved: [] as string[],
    Fixed: [] as string[],
    "Other changes": [] as string[],
  };
  const visible: Partial<Record<string, keyof typeof sections>> = {
    feat: "New",
    perf: "Improved",
    fix: "Fixed",
    revert: "Other changes",
  };
  for (const { commit } of pages.flatMap((page) => page.commits)) {
    const subject = commit.message.split("\n", 1)[0]!;
    const title = parseTitle(subject);
    const section = !title
      ? "Other changes"
      : title.breaking
        ? "Breaking changes"
        : visible[title.type];
    if (!section) continue;
    const scope = title?.scope ? "**" + title.scope + ":** " : "";
    const text = title && title.type !== "revert" ? scope + title.description : subject;
    // Show placeholders such as <project> and never notify the owner of an @name.
    // Code spans are already literal and would display the escapes.
    const safe = text
      .split(/(`[^`]*`)/)
      .map((part, i) => (i % 2 ? part : part.replaceAll("<", "&lt;").replaceAll("@", "@&#8203;")));
    sections[section].push("- " + safe.join(""));
  }
  const lists = Object.entries(sections)
    .filter(([, changes]) => changes.length)
    .map(([heading, changes]) => "## " + heading + "\n" + changes.join("\n") + "\n\n");
  // Compare commits because pruning removes the previous nightly's tag.
  const link = "[All changes since " + previous.slice(0, 7) + "](" + pages[0].html_url + ")\n\n";
  return lists.join("") + link;
}

export function publish(
  dir: string,
  version: string,
  sha: string,
  gh: Gh,
  checksum: (files: string[]) => string | Buffer,
  key: KeyObject,
) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  const files = installers(dir, version);
  // An existing tag would make gh ignore --target.
  const tags: { ref: string }[] = JSON.parse(
    gh("api", "repos/{owner}/{repo}/git/matching-refs/tags/v" + version),
  );
  assert.ok(!tags.some(({ ref }) => ref === "refs/tags/v" + version), "Nightly tag already exists");
  const previous = published(gh)[0];
  const changes = previous ? changelog(previous.target_commitish, sha, gh) : "";
  signUpdate(dir, version, files, key);
  files.push("nightly.json");
  writeFileSync(join(dir, "SHA256SUMS"), checksum(files), { flag: "wx" });
  // With assets, gh creates a draft, uploads all files, then publishes it.
  console.log(
    gh(
      "release",
      "create",
      "v" + version,
      "--prerelease",
      "--latest=false",
      "--target",
      sha,
      "--title",
      "Nightly " + version + " (" + sha.slice(0, 7) + ")",
      "--notes",
      changes +
        "Preview of " +
        sha +
        ". Check downloads against SHA256SUMS. The desktop uses FFmpeg under LGPL 2.1 or later. Download its matching source in FFmpeg-source.tar.gz.",
      ...files,
      "SHA256SUMS",
    ),
  );
  for (const { tag_name } of published(gh).slice(14)) {
    gh("release", "delete", tag_name, "--yes", "--cleanup-tag");
  }
}

if (import.meta.main) {
  const { SHA, VERSION, GITHUB_OUTPUT, PUBLISH, GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT } =
    process.env;
  const signingKey = process.env.TUKI_UPDATE_SIGNING_KEY;
  delete process.env.TUKI_UPDATE_SIGNING_KEY;
  const action = process.argv[2];
  const dir = action === "publish" ? "dist" : ".";
  const gh: Gh = (...args) =>
    execFileSync("gh", args, {
      cwd: dir,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
  if (action === "plan") {
    assert.ok(
      GITHUB_OUTPUT && SHA && GITHUB_RUN_NUMBER && GITHUB_RUN_ATTEMPT,
      "Missing nightly run metadata",
    );
    const manifest = readFileSync("apps/desktop/package.json", "utf8");
    const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    const version = plan(JSON.parse(manifest).version, GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT, date);
    const release = shouldPublish(PUBLISH === "true", SHA, gh);
    console.log("Nightly", version, SHA, { publish: release });
    appendFileSync(GITHUB_OUTPUT, "version=" + version + "\npublish=" + release + "\n");
  } else if (action === "assets") {
    assert.ok(GITHUB_OUTPUT && VERSION, "Missing nightly output or version");
    const paths = assets("apps/desktop/release", "apps/cli/out", VERSION, process.platform);
    appendFileSync(GITHUB_OUTPUT, "paths<<EOF\n" + paths.join("\n") + "\nEOF\n");
  } else {
    assert.equal(action, "publish");
    assert.ok(VERSION && SHA, "Missing nightly version or revision");
    assert.ok(signingKey, "Nightly signing key missing");
    const key = createPrivateKey({
      key: Buffer.from(signingKey, "base64"),
      format: "der",
      type: "pkcs8",
    });
    const { updateKey } = await import("../../apps/desktop/src/main/update-key.ts");
    assert.ok(
      createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64") === updateKey,
      "Nightly signing key mismatch",
    );
    publish(dir, VERSION, SHA, gh, (files) => execFileSync("sha256sum", files, { cwd: dir }), key);
  }
}

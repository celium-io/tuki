import { generateKeyPairSync, verify } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assets, changelog, installers, plan, publish, shouldPublish } from "./nightly.ts";

const sha = "a".repeat(40);
const version = "0.1.0-nightly.20260115.15";
const releases = Array.from({ length: 15 }, (_, index) => ({
  draft: false,
  prerelease: true,
  target_commitish: sha,
  tag_name: "v0.1.0-nightly.20260115." + (index + 1),
  published_at: new Date(index * 1000).toISOString(),
}));
const others = [
  { ...releases[0], tag_name: "v0.1.0-nightly.20260115.19", draft: true },
  { ...releases[0], tag_name: "v0.1.0-nightly.20260115.20", prerelease: false },
  { ...releases[0], tag_name: "another-nightly.20260115.21" },
];
const pages = JSON.stringify([others, releases.slice(5), releases.slice(0, 5)]);
const base = "b".repeat(40);
const compare = "https://github.com/example/app/compare/" + base + "..." + sha;
const comparison = (...pages: string[][]) =>
  JSON.stringify(
    pages.map((messages) => ({
      html_url: compare,
      commits: messages.map((message) => ({ commit: { message } })),
    })),
  );

test("only a new Quality commit can publish and a fresh attempt gets a new version", () => {
  assert.equal(plan("0.1.0", "15", "1", "20260115"), version);
  assert.equal(plan("0.1.0", "15", "2", "20260115"), version + ".2");
  assert.throws(() => plan("0.1.0\npublish=true", "15", "1", "20260115"));
  assert.equal(shouldPublish(false, sha, assert.fail), false);
  assert.equal(
    shouldPublish(true, sha, () => pages),
    false,
  );
  assert.equal(
    shouldPublish(true, sha, () => JSON.stringify([others])),
    true,
  );
});

test("release notes group the changes since the previous nightly", () => {
  const notes = changelog(base, sha, (...args) => {
    assert.deepEqual(args, [
      "api",
      "repos/{owner}/{repo}/compare/" + base + "..." + sha + "?per_page=100",
      "--paginate",
      "--slurp",
    ]);
    return comparison(
      [
        "fix(phone): refuse a stale pairing (#1)\n\n* feat: a branch commit",
        "feat: search <project> messages with @example (#2)",
        "Show agent changes (#3)",
        "chore(deps): Bump example from 1.0.0 to 2.0.0 (#4)",
      ],
      [
        "refactor(server)!: drop the old profile format (#5)",
        "perf: open <long> threads with `<name>` and `@example/app` faster (#6)",
        "revert: search archived threads (#7)",
        "feat(whiteboard): keep diagrams connected (#8)",
      ],
    );
  });
  assert.equal(
    notes,
    [
      "## Breaking changes",
      "- **server:** drop the old profile format (#5)",
      "",
      "## New",
      "- search &lt;project> messages with @&#8203;example (#2)",
      "- **whiteboard:** keep diagrams connected (#8)",
      "",
      "## Improved",
      "- open &lt;long> threads with `<name>` and `@example/app` faster (#6)",
      "",
      "## Fixed",
      "- **phone:** refuse a stale pairing (#1)",
      "",
      "## Other changes",
      "- Show agent changes (#3)",
      "- revert: search archived threads (#7)",
      "",
      "[All changes since " + base.slice(0, 7) + "](" + compare + ")",
      "",
      "",
    ].join("\n"),
  );
  assert.equal(
    changelog(base, sha, () => comparison(["ci: retry setup (#9)"])),
    "[All changes since " + base.slice(0, 7) + "](" + compare + ")\n\n",
  );
});

test("publish exactly eight downloads, FFmpeg source and their checksums before pruning only old nightlies", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "nightly-"));
  const names = [
    "FFmpeg-source.tar.gz",
    "Tuki-Setup-" + version + "-x64.exe",
    ...["linux-amd64.deb", "linux-x86_64.AppImage", "mac-arm64.dmg", "mac-arm64.zip"].map(
      (suffix) => "Tuki-" + version + "-" + suffix,
    ),
  ];
  const cli = ["win32-x64", "linux-x64", "darwin-arm64"].map(
    (platform) => "Tuki-CLI-" + version + "-" + platform + ".zip",
  );
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const map = names[1] + ".blockmap";
  const expected = [...[...names, ...cli, map].sort(), "nightly.json"];
  const calls: string[][] = [];
  let tags = [{ ref: "refs/tags/v" + version }];
  let published = pages;
  const run = () =>
    publish(
      dir.path,
      version,
      sha,
      (...args) => {
        if (args[0] === "api" && args[1]?.includes("matching-refs")) {
          assert.equal(args[1], "repos/{owner}/{repo}/git/matching-refs/tags/v" + version);
          return JSON.stringify(tags);
        }
        if (args[0] === "api" && args[1]?.includes("/compare/")) {
          // The newest published nightly, not a draft or a stable release.
          assert.ok(args[1].includes("/compare/" + base + "..." + sha), args[1]);
          return comparison(["feat: keep diagrams connected (#8)"]);
        }
        if (args[0] === "api") return published;
        calls.push(args);
        if (args[1] === "create") {
          assert.equal(readFileSync(join(dir.path, "SHA256SUMS"), "utf8"), "checksums");
          return "Published";
        }
        return "";
      },
      (files) => {
        assert.deepEqual(files, expected);
        return "checksums";
      },
      privateKey,
    );
  using cliDir = mkdtempDisposableSync(join(tmpdir(), "cli-"));
  for (const file of [...names.slice(0, 5), ...cli.slice(1)])
    writeFileSync(join(dir.path, file), "app");
  writeFileSync(join(dir.path, map), "map");
  writeFileSync(join(dir.path, names[3]!), Buffer.from([1, 2, 3, 0, 0, 0, 2]));
  assert.throws(() => assets(dir.path, cliDir.path, version, "win32"), /win32-x64.zip/);
  writeFileSync(join(cliDir.path, cli[0]!), "headless");
  const paths = assets(dir.path, cliDir.path, version, "win32");
  assert.deepEqual(paths, [
    dir.path + "/" + names[1],
    dir.path + "/" + map,
    dir.path + "/" + cli[0],
  ]);
  assert.equal(readFileSync(paths[2]!, "utf8"), "headless");
  assert.deepEqual(installers(dir.path, version, "win32"), [names[1], map, cli[0]]);
  assert.deepEqual(
    installers(dir.path, version, "linux").sort(),
    [...names.slice(2, 4), cli[1]].sort(),
  );
  assert.throws(() => installers(dir.path, version, "darwin"), /mac-arm64.zip/);
  assert.throws(run, /nightly downloads and FFmpeg source/);
  const zip = join(dir.path, names.at(-1)!);
  writeFileSync(zip, "");
  assert.throws(() => installers(dir.path, version, "darwin"), /Invalid download/);
  assert.throws(run, /Invalid download/);
  assert.equal(calls.length, 0);
  writeFileSync(zip, "bundle");
  assert.deepEqual(installers(dir.path, version, "darwin"), [...names.slice(4), cli[2]]);
  writeFileSync(join(dir.path, names[0]!), "");
  assert.throws(run, /Invalid download/);
  writeFileSync(join(dir.path, names[0]!), "source");
  assert.throws(run, /Nightly tag already exists/);
  assert.equal(calls.length, 0);
  tags = [{ ref: "refs/tags/v" + version + "0" }];
  published = JSON.stringify([
    others,
    releases.map((release, index) =>
      index === releases.length - 1 ? { ...release, target_commitish: base } : release,
    ),
  ]);
  run();
  const { payload, signature } = JSON.parse(readFileSync(join(dir.path, "nightly.json"), "utf8"));
  assert.ok(verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64")));
  assert.equal(
    JSON.parse(payload).downloads.find((f: { url: string }) => f.url.endsWith(".AppImage"))
      .blockMapSize,
    2,
  );
  assert.deepEqual(calls[0]!.slice(0, 7), [
    "release",
    "create",
    "v" + version,
    "--prerelease",
    "--latest=false",
    "--target",
    sha,
  ]);
  assert.deepEqual(calls[0]!.slice(-12), [...expected, "SHA256SUMS"]);
  const notes = calls[0]![calls[0]!.indexOf("--notes") + 1]!;
  assert.match(notes, /^## New\n- keep diagrams connected \(#8\)\n/);
  assert.ok(notes.includes("\n\nPreview of " + sha + ". Check downloads against SHA256SUMS."));
  assert.deepEqual(calls.slice(1), [
    ["release", "delete", releases[0]!.tag_name, "--yes", "--cleanup-tag"],
  ]);
});

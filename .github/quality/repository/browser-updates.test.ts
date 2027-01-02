import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { desktopPin, newer, shellDigest, verifyElectronArchive } from "../browser-updates.ts";
import { root, readYaml, type Job } from "./config.ts";

test("an Electron-only dependency bump cannot strand nightly packaging", async () => {
  const manifest = await readFile(new URL("apps/desktop/package.json", root), "utf8");
  const source = await readFile(new URL("apps/desktop/packaging/ffmpeg.ts", root), "utf8");
  const version = desktopPin(manifest, source);
  assert.throws(() => desktopPin(manifest.replace(version, "0.0.0"), source), /FFmpeg/);
});

test("browser proposals advance numeric stable pins without accepting release candidates or downgrades", () => {
  assert.ok(newer("45.10.0", "45.9.2"));
  assert.ok(newer("159.0.8154.112", "159.0.8154.107"));
  assert.ok(!newer("46.0.0", "46.0.0"));
  assert.ok(!newer("45.9.9", "45.10.0"));
  for (const value of ["47.0.0-beta.1", "47.0.0-beta", "47.0", "47..0", "47.0.0/../"])
    assert.throws(() => newer(value, "45.9.9"));
});

test("archive verification rejects changed bytes, a different asset and missing metadata", () => {
  const bytes = Buffer.from("abc");
  const changed = Buffer.from("abd");
  const sums = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad *media.zip";
  verifyElectronArchive("media.zip", bytes, sums);
  assert.throws(() => verifyElectronArchive("media.zip", changed, sums));
  assert.throws(() => verifyElectronArchive("other.zip", bytes, sums));
  const metadata = "crc32c=Nks/tw==, md5=kAFQmDzST7DWlj99KOF/cg==";
  assert.equal(shellDigest(bytes, metadata), "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
  assert.throws(() => shellDigest(changed, metadata));
  assert.throws(() => shellDigest(bytes, null));
});

test("daily browser patches require checks and cannot publish or push", async () => {
  const workflow = await readYaml<{
    permissions: Record<string, string>;
    on: { schedule: { cron: string }[] };
    jobs: { propose: Job };
  }>(".github/workflows/browser-updates.yml");
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.match(workflow.on.schedule[0]!.cron, /^\d+ \d+ \* \* \*$/);
  const { propose } = workflow.jobs;
  assert.equal(propose.permissions, undefined);
  const [checkout, , plan, checks, upload] = propose.steps;
  assert.equal(checkout?.with["persist-credentials"], false);
  assert.equal(plan?.run, "node .github/quality/browser-updates.ts");
  assert.equal(checks?.if, "steps.pins.outputs.changed == 'true'");
  assert.equal(upload?.if, checks?.if);
  assert.match(
    checks!.run!,
    /pnpm install --frozen-lockfile[\s\S]*moon run desktop:test desktop:build server:test-browser --force[\s\S]*git diff -- .* > browser-updates.patch/,
  );
  assert.equal(upload?.with.path, "browser-updates.patch");
});

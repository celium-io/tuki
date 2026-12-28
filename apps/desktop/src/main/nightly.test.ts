import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempDisposableSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newest, authenticatedFile, replaceImage } from "./nightly.ts";

const current = "0.1.0-nightly.20261201.9";
const version = "0.1.0-nightly.20261201.10";
const sha512 = createHash("sha512").update("new").digest("base64");

test("only newer immutable published nightlies, ordered numerically including retries", () => {
  const release = { tag_name: "v" + version, immutable: true, prerelease: true, draft: false };
  const skipped = [
    { ...release, draft: true },
    { ...release, immutable: false },
    { ...release, prerelease: false },
    { ...release, tag_name: "v1.0.0" },
    { ...release, tag_name: "v2.0.0-beta.1" },
  ];
  assert.equal(newest(current, skipped), undefined);
  assert.equal(newest(current, [...skipped, release]), version);
  assert.equal(newest(version, [release]), undefined);
  assert.equal(newest("0.1.0", [release]), undefined);
  assert.equal(
    newest(version, [{ ...release, tag_name: "v" + version + ".2" }, release]),
    version + ".2",
  );
});

test("only a signed manifest for the selected release and installer can supply the digest", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const file = { url: "Tuki-Setup-" + version + "-x64.exe", size: 3, sha512 };
  const payload = JSON.stringify({ version, downloads: [file] });
  const signed = {
    payload,
    signature: sign(null, Buffer.from(payload), privateKey).toString("base64"),
  };
  assert.deepEqual(authenticatedFile(signed, version, "win32", key), file);
  assert.throws(() => authenticatedFile(signed, version, "win32"), /signature/);
  assert.throws(
    () => authenticatedFile({ ...signed, payload: payload + " " }, version, "win32", key),
    /signature/,
  );
  assert.throws(() => authenticatedFile(signed, current, "win32", key));
  assert.throws(() => authenticatedFile(signed, version, "linux", key), /matching/);
});

test("a changed cached download leaves the installed AppImage untouched", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "images-"));
  const source = join(dir.path, "download");
  const image = join(dir.path, "app");
  writeFileSync(image, "old");
  writeFileSync(source, "bad");
  await assert.rejects(
    replaceImage(source, image, sha512, () => true),
    /Invalid download/,
  );
  assert.equal(readFileSync(image, "utf8"), "old");
  assert.deepEqual(readdirSync(dir.path).sort(), ["app", "download"]);
  writeFileSync(source, "new");
  await assert.rejects(
    replaceImage(source, image, sha512, () => false),
    /Server changed/,
  );
  assert.equal(readFileSync(image, "utf8"), "old");
  await replaceImage(source, image, sha512, () => true);
  assert.equal(readFileSync(image, "utf8"), "new");
});

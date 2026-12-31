import { createHash, verify } from "node:crypto";
import { createReadStream, constants } from "node:fs";
import { copyFile, chmod, rename, unlink } from "node:fs/promises";
import { gt, valid } from "semver";
import { z } from "zod";
import { updateKey } from "./update-key.ts";

export const releases = "https://github.com/celium-io/tuki/releases";
export function nightly(version: string) {
  return /^\d+\.\d+\.\d+-nightly\.\d{8}\.\d+(?:\.\d+)?$/.test(version) && !!valid(version);
}

export function newest(current: string, list: unknown) {
  if (!nightly(current)) return;
  let latest = current;
  for (const item of z
    .array(
      z.object({
        tag_name: z.string(),
        draft: z.boolean(),
        prerelease: z.boolean(),
        immutable: z.boolean().optional(),
      }),
    )
    .parse(list)) {
    if (item.draft || !item.prerelease || !item.immutable || !item.tag_name.startsWith("v"))
      continue;
    const version = item.tag_name.slice(1);
    if (nightly(version) && gt(version, latest)) latest = version;
  }
  return latest === current ? undefined : latest;
}

export function authenticatedFile(
  envelope: unknown,
  version: string,
  platform: "win32" | "linux",
  key = updateKey,
) {
  const { payload, signature } = z
    .object({ payload: z.string(), signature: z.string() })
    .parse(envelope);
  if (
    !verify(
      null,
      Buffer.from(payload),
      { key: Buffer.from(key, "base64"), type: "spki", format: "der" },
      Buffer.from(signature, "base64"),
    )
  )
    throw Error("Invalid update signature");
  const info = z
    .object({
      version: z.literal(version),
      downloads: z.array(
        z.object({
          url: z.string(),
          size: z.int().positive(),
          sha512: z.string().length(88),
          blockMapSize: z.int().positive().optional(),
        }),
      ),
    })
    .parse(JSON.parse(payload));
  const name =
    platform === "win32"
      ? "Tuki-Setup-" + version + "-x64.exe"
      : "Tuki-" + version + "-linux-x86_64.AppImage";
  const file = info.downloads.find((f) => f.url === name);
  if (!file || !nightly(version)) throw Error("No matching installer");
  return file;
}

export async function checkBytes(path: string, expected: string) {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest("base64") !== expected) throw Error("Invalid download");
}

// Stage beside the running image so a full drive or failed copy leaves it runnable.
export async function replaceImage(
  source: string,
  image: string,
  expected: string,
  ownsServer: () => boolean,
) {
  const next = image + ".update-" + process.pid;
  await copyFile(source, next, constants.COPYFILE_EXCL);
  try {
    await checkBytes(next, expected);
    await chmod(next, 0o755);
    if (!ownsServer()) throw Error("Server changed during update");
    await rename(next, image);
  } finally {
    await unlink(next).catch(() => {});
  }
}

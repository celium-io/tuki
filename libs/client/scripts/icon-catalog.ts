// Lucide publishes search tags and categories in its repository, not in lucide-react.
// Unpack the source of the installed lucide-react version, then run from libs/client:
//   node scripts/icon-catalog.ts <unpacked lucide source>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Metadata = { tags: string[]; categories: string[]; deprecated?: boolean };

const [source] = process.argv.slice(2);
if (!source) throw new Error("Pass the unpacked Lucide source directory");

function read<T>(folder: string) {
  const directory = join(source!, folder);
  return new Map(
    readdirSync(directory)
      .filter((file) => file.endsWith(".json"))
      .sort()
      .map((file): [string, T] => [
        file.slice(0, -5),
        JSON.parse(readFileSync(join(directory, file), "utf8")),
      ]),
  );
}

const icons = read<Metadata>("icons");
const categories = read<{ title: string }>("categories");

// A variant such as bug-off inherits the values of bug through "$extends:bug".
function values(name: string, field: "tags" | "categories", seen = new Set<string>()): string[] {
  if (seen.has(name)) return [];
  seen.add(name);
  return (icons.get(name)?.[field] ?? []).flatMap((value) => {
    if (value.startsWith("$extends:")) return values(value.slice(9), field, seen);
    return value.startsWith("$") ? [] : [value];
  });
}

// Search still finds a renamed icon by its former name, such as history.
const installed = new URL("dist/esm/icons/", import.meta.resolve("lucide-react/package.json"));
const former = new Map<string, string[]>();
for (const file of readdirSync(installed)) {
  if (!file.endsWith(".mjs")) continue;
  const target = /^export \{ default \} from '\.\/([\w-]+)\.mjs'/.exec(
    readFileSync(new URL(file, installed), "utf8"),
  )?.[1];
  if (target) former.set(target, [...(former.get(target) ?? []), file.slice(0, -4)]);
}

const names = [...icons.keys()].filter((name) => !icons.get(name)!.deprecated);
const { version } = JSON.parse(
  readFileSync(new URL(import.meta.resolve("lucide-react/package.json")), "utf8"),
);
// The first section covers Lucide's own work. The rest covers drawings, which this file has none of.
const [license] = readFileSync(
  new URL("LICENSE", import.meta.resolve("lucide-react/package.json")),
  "utf8",
).split(/\s+---/);
const catalog = {
  license: license!.trim(),
  version,
  categories: [...categories].map(([id, { title }]) => [
    title,
    names.filter((name) => values(name, "categories").includes(id)).join(" "),
  ]),
  keywords: Object.fromEntries(
    names.map((name) => [
      name,
      [...new Set([...(former.get(name) ?? []), ...values(name, "tags")])].join(",").toLowerCase(),
    ]),
  ),
};
writeFileSync(
  new URL("../src/iconPicker/catalog.json", import.meta.url),
  JSON.stringify(catalog, null, 2) + "\n",
);

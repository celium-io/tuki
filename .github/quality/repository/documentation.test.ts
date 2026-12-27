import assert from "node:assert/strict";
import { posix } from "node:path";
import { access, readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { load } from "js-yaml";
import { root, skills, readYaml } from "./config.ts";

// GitHub heading anchors: lowercase, punctuation removed and spaces as hyphens.
function headingAnchors(markdown: string) {
  const anchors = new Set();
  for (const [, heading] of markdown.matchAll(/^#{1,6}\s+(.+?)\s*$/gm))
    anchors.add(
      heading!
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replace(/\s/g, "-"),
    );
  return anchors;
}

test("readers can reach each user guide from navigation and the local feature finder", async () => {
  const docs = new URL("apps/docs/src/content/docs/", root);
  const { sidebar } = await import(new URL("apps/docs/sidebar.ts", root).href);
  const pages = (await readdir(docs, { recursive: true }))
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path.endsWith(".mdx"))
    .map((path) => path.slice(0, -4));
  type Item = import("../../../apps/docs/sidebar.ts").SidebarItem;
  function linksIn(items: Item[]): string[] {
    return items.flatMap((item) => (typeof item === "string" ? [item] : linksIn(item.items)));
  }
  assert.deepEqual(linksIn(sidebar).sort(), pages.sort());

  const index = await readFile(new URL("reference/features.mdx", docs), "utf8");
  const links = new Set([...index.matchAll(/\]\(\/([^#)]*)/g)].map((m) => m[1] || "index"));
  for (const page of pages) {
    if (page !== "reference/features")
      assert.ok(links.has(page), "Missing feature link to " + page);
  }
});

test("package READMEs and shared skills have real commands and links", async () => {
  const rules = await readFile(new URL("AGENTS.md", root), "utf8");
  const review = rules.split(/^## Documentation review\s*$/m)[1]?.split(/^## /m)[0];
  assert.ok(review?.includes(".agents/skills/tuki-readme/SKILL.md"), "Point to the README skill");

  const packages = ["e2e/README.md"];
  for (const group of ["apps", "libs"]) {
    for (const entry of await readdir(new URL(group + "/", root), { withFileTypes: true }))
      if (entry.isDirectory()) packages.push(group + "/" + entry.name + "/README.md");
  }
  assert.ok(packages.length >= 6, "Expected the apps and libraries");
  const tasks = new Map<string, string[]>();
  async function hasTask(project: string, task: string) {
    if (!tasks.has(project)) {
      const dir = project === "root" ? "" : packages.find((p) => p.split("/").at(-2) === project);
      assert.ok(dir !== undefined, "Unknown Moon project " + project);
      const config = await readYaml((dir ? dir.replace(/README\.md$/, "") : "") + "moon.yml");
      tasks.set(project, Object.keys(config.tasks ?? {}));
    }
    return tasks.get(project)?.includes(task);
  }

  const declared = (await readYaml("moon.yml")).fileGroups.repository;
  for (const path of [...packages, "README.md", "DEVELOPMENT.md", ...skills]) {
    const file = new URL(path, root);
    const text = await readFile(file, "utf8").catch(() => assert.fail("Missing " + path));
    if (skills.includes(path)) {
      assert.ok(declared.includes(path), "Missing repository input " + path);
      assert.ok(rules.includes("](" + path + ")"), "AGENTS.md must link to " + path);
      const frontmatter = text.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n/);
      assert.ok(frontmatter?.[1], path + " needs skill metadata");
      const { name, description } = load(frontmatter[1]) as {
        name?: string;
        description?: string;
      };
      assert.equal(name, path.split("/")[2], path + " must use its directory name");
      assert.ok(description?.trim(), path + " needs a description");
      if (name === "tuki-client") assert.match(description!, /performance/i);
    } else assert.match(text, /^# \S/, path + " must start with its name");
    for (const [, targets] of text.matchAll(/moon run ((?:[\w-]+:[\w-]+ ?)+)/g)) {
      for (const target of targets!.trim().split(" ")) {
        const [project, task] = target.split(":");
        assert.ok(project && task);
        assert.ok(await hasTask(project, task), path + " names a missing task " + target);
      }
    }
    for (const [, link, anchor] of text.matchAll(/\]\(([^)#\s]+)(?:#([^)\s]*))?\)/g)) {
      assert.ok(link);
      if (/^[a-z]+:/i.test(link)) continue;
      const target = new URL(link, file);
      await access(target).catch(() => assert.fail(path + " links to a missing " + link));
      // Only Markdown anchors are read. The docs build checks the anchors of .mdx pages.
      if (!anchor || !link.endsWith(".md")) continue;
      const read = target.href.slice(root.href.length);
      assert.ok(
        declared.some((input) => posix.matchesGlob(read, input)),
        path + " reads " + read + " for an anchor. Declare it in the repository inputs.",
      );
      assert.ok(
        headingAnchors(await readFile(target, "utf8")).has(anchor),
        path + " links to a missing " + link + "#" + anchor,
      );
    }
  }
});

function linksToReleases(markdown: string) {
  const links = [...markdown.matchAll(/\[GitHub Releases\]\(([^)\r\n]*)\)/g)];
  return (
    links.length > 0 &&
    links.every(([, destination]) => destination === "https://github.com/yuvalb/tuki/releases")
  );
}

test("the releases URL must be the link destination, even when another link is correct", () => {
  const url = "https://github.com/yuvalb/tuki/releases";
  const link = (target: string) => `[GitHub Releases](${target})`;
  assert.equal(linksToReleases(url), false);
  assert.equal(linksToReleases(link("https://example.org/?next=" + url)), false);
  assert.equal(linksToReleases(link(url) + " " + link(url + "/other")), false);
});

test("readers without a package are sent to a source build", async () => {
  const guide = (page: string) =>
    readFile(new URL("apps/docs/src/content/docs/" + page + ".mdx", root), "utf8");
  // The guides once sent everyone to releases that only repository members could open.
  const [readme, packages, quickstart, headless] = await Promise.all([
    readFile(new URL("README.md", root), "utf8"),
    guide("nightly"),
    guide("quickstart"),
    guide("guides/headless"),
  ]);
  const source = quickstart.split("## Run from source")[1]?.split("\n### ")[0] ?? "";
  for (const text of [readme, packages, source]) {
    assert.ok(linksToReleases(text), "Link GitHub Releases directly to the Tuki releases page");
    assert.doesNotMatch(text, /no public downloads yet/i);
  }
  assert.ok(
    packages.includes("/quickstart#run-from-source") &&
      packages.indexOf("/quickstart#run-from-source") < packages.indexOf("## Check and install"),
    "Offer the source build before the package steps",
  );
  assert.equal(
    quickstart.match(/git clone https:\/\/github\.com\/yuvalb\/tuki\.git/g)?.length,
    2,
    "Give both shells the public clone address",
  );
  // Two builds once raced to install the pinned Rust on a new computer and both failed.
  for (const text of [readme, quickstart])
    assert.equal(
      text.match(/moon setup\n\s*rustup toolchain install\n/g)?.length,
      2,
      "Install the pinned Rust before the first build",
    );
  // A clean Windows computer blocks pnpm's launcher scripts, and the README once skipped the clone.
  for (const text of [readme, quickstart]) {
    const windows = text.match(/```powershell\n[\s\S]+?```/)?.[0].replace(/^ +/gm, "");
    assert.match(
      windows ?? "",
      /^```powershell\nSet-ExecutionPolicy -Scope Process RemoteSigned -Force\ngit clone https:\/\/github\.com\/yuvalb\/tuki\.git\nSet-Location tuki\nmoon setup\n/,
      "Allow local scripts and get the code before the Windows setup",
    );
    assert.match(text, /Run it again in each new terminal/);
    // Without the C++ tools, rustup's Windows installer stops to ask about them.
    const tools = text.indexOf("build tools");
    assert.ok(tools > 0 && tools < text.indexOf("https://rustup.rs/"), "List build tools first");
  }
  const pages = new URL("apps/docs/src/content/docs/", root);
  for (const page of await readdir(pages, { recursive: true })) {
    if (!page.endsWith(".mdx")) continue;
    const text = await readFile(new URL(page.replaceAll("\\", "/"), pages), "utf8");
    for (const [block] of text.matchAll(/```powershell\n[\s\S]+?```/g))
      if (/^ *moon /m.test(block))
        assert.match(block, /^```powershell\n *Set-ExecutionPolicy -Scope Process /, page);
  }
  assert.match(headless.split("## Set up the host")[1]!.split("\n2. ")[0]!, /cli:package/);
  // Source builds keep one version, and `tuki update` refuses the version it already has.
  const update = headless.split("## Update the CLI")[1]!.split("tuki update")[0]!;
  for (const step of [/git pull/, /cli:package/, /stop every host/i, /Rename the CLI folder/])
    assert.match(update, step);
});

test("the repository README stays a short front page that links to published guides", async () => {
  const text = await readFile(new URL("README.md", root), "utf8");
  assert.ok(text.split("\n").length <= 120, "Move details to the guides or DEVELOPMENT.md");
  const intro = text.slice(0, text.indexOf("## Why Tuki"));
  assert.match(intro, /<picture>.*prefers-color-scheme: dark.*alt="Tuki".*<\/picture>/s);
  for (const theme of ["dark", "light"]) {
    const logo = `apps/docs/src/assets/tuki-${theme}.svg`;
    assert.ok(intro.includes(`${theme === "dark" ? "srcset" : "src"}="${logo}"`), logo);
    await access(new URL(logo, root));
  }
  const setup = text.slice(text.indexOf("## Build from source"), text.indexOf("## Documentation"));
  assert.match(setup, /Windows.*PowerShell[\s\S]+& \(moon bin pnpm\) install --frozen-lockfile/);
  assert.match(setup, /macOS.*Linux[\s\S]+"\$\(moon bin pnpm\)" install --frozen-lockfile/);
  assert.match(intro, /\]\(https:\/\/docs\.tuki\.run\/quickstart\)/, "Lead with the quickstart");
  assert.doesNotMatch(intro, /docs\.tuki\.run\/nightly/, "Keep packages out of the intro");
  const sections = [...text.matchAll(/^## (.+)$/gm)].map(([, heading = ""]) => heading);
  const required = ["Why Tuki", "Install", "Build from source", "Documentation"];
  required.push("Contributing", "Security", "License");
  assert.deepEqual(
    sections.filter((heading) => required.includes(heading)),
    required,
    "README sections",
  );
  assert.doesNotMatch(text, /\]\(apps\/docs\/src\//, "Link people to docs.tuki.run");
  assert.match(
    text,
    /isn't affiliated with or endorsed by their makers/,
    "Keep the agent disclaimer",
  );

  const pages = new URL("apps/docs/src/content/docs/", root);
  const url = /https?:\/\/docs\.tuki\.run\/?([^\s)#>"'\]]*)(?:#([^\s)>"'\]]*))?/g;
  const links = [...text.matchAll(url)];
  assert.ok(links.length >= 5, "Expected links to the guides");
  // A bare URL can end a sentence.
  const trim = (part = "") => part.replace(/[.,;:!?]+$/, "");
  for (const [, link, hash] of links) {
    const [page, anchor] = [trim(link), trim(hash)];
    const file = new URL((page.replace(/\/$/, "") || "index") + ".mdx", pages);
    const guide = await readFile(file, "utf8").catch(() => assert.fail("No guide for /" + page));
    if (anchor) assert.ok(headingAnchors(guide).has(anchor), "Missing /" + page + "#" + anchor);
  }
});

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

// The words a reader sees. Code, screenshots, link targets and markup don't count.
function wordsIn(guide: string) {
  const prose = guide
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/^import .*$/gm, "")
    .replace(/<\/?[A-Za-z][^>]*>/g, " ")
    .replace(/\]\([^)]*\)/g, "]");
  return prose.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

test("word counts skip code, screenshots and link targets", () => {
  const guide = [
    "---\ntitle: Not counted\n---\n",
    'import GuideShot from "./GuideShot.astro";\n',
    '<GuideShot src="/images/a.png" width={1} height={1} alt="Four words not counted" />\n',
    "```sh\nmoon run docs:dev\n```\n",
    "<details>\n<summary>Two words</summary>\n\nAnd [three more](/guides/queue#stop) – here.\n",
  ].join("\n");
  assert.equal(wordsIn(guide), 6);
});

test("guides stay under 600 words", async () => {
  const { sidebar } = await import(new URL("apps/docs/sidebar.ts", root).href);
  type Item = import("../../../apps/docs/sidebar.ts").SidebarItem;
  // People search these pages for one answer, so they can run long.
  const lookup = (sidebar as Item[]).find(
    (item) => typeof item !== "string" && item.label === "Look it up",
  );
  assert.ok(lookup && typeof lookup !== "string");
  const docs = new URL("apps/docs/src/content/docs/", root);
  let checked = 0;
  for (const path of await readdir(docs, { recursive: true })) {
    if (!path.endsWith(".mdx")) continue;
    const page = path.replaceAll("\\", "/").slice(0, -4);
    if (lookup.items.includes(page)) continue;
    const words = wordsIn(await readFile(new URL(page + ".mdx", docs), "utf8"));
    assert.ok(words <= 600, page + " has " + words + " words. Cut or split it.");
    checked++;
  }
  assert.ok(checked >= 20, "Expected the guides");
});

test("links to a section that moved still reach it", async () => {
  const { moved } = (await import(
    new URL("apps/docs/moved.ts", root).href
  )) as typeof import("../../../apps/docs/moved.ts");
  const anchorsOn = async (page: string) => {
    const guide = new URL("apps/docs/src/content/docs/" + page + ".mdx", root);
    return headingAnchors(
      await readFile(guide, "utf8").catch(() => assert.fail("No guide for /" + page)),
    );
  };
  for (const [page, sections] of Object.entries(moved)) {
    const current = await anchorsOn(page);
    for (const [old, target] of Object.entries(sections)) {
      const from = "/" + page + "#" + old;
      assert.ok(!current.has(old), from + " exists again. Remove it from moved.ts.");
      const [to = "", anchor] = target.slice(1).split("#");
      assert.ok(target.startsWith("/") && (to !== page || anchor), from + " needs a new place");
      const there = await anchorsOn(to);
      // Every page title has this ID.
      if (anchor && anchor !== "_top") assert.ok(there.has(anchor), from + " leads to " + target);
    }
  }
});

test("a guide that moved forwards readers to a real page and section", async () => {
  const published = new URL("apps/docs/src/content/docs/", root);
  const list = await readFile(new URL("apps/docs/public/_redirects", root), "utf8");
  const rules = list.split("\n").filter(Boolean);
  const sources = rules.map((rule) => rule.split(/\s+/)[0]);
  assert.deepEqual(
    sources,
    [...new Set(sources)],
    "Cloudflare uses only the first rule for a page",
  );
  for (const page of ["/guides/first-fix", "/guides/previews"])
    assert.ok(sources.includes(page), "Keep the redirect for " + page);
  for (const rule of rules) {
    const [from = "", target = "", status] = rule.split(/\s+/);
    assert.equal(status, "301", rule);
    await assert.rejects(access(new URL("." + from + ".mdx", published)), from + " still exists");
    const [page = "", anchor] = target.slice(1).split("#");
    const guide = new URL((page || "index") + ".mdx", published);
    const text = await readFile(guide, "utf8").catch(() => assert.fail("No guide for " + target));
    if (anchor) assert.ok(headingAnchors(text).has(anchor), "Missing " + target);
  }
});

test("project rules, READMEs and shared skills have real commands and links", async () => {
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
  const documents = [...packages, "AGENTS.md", "README.md", "DEVELOPMENT.md", ...skills];
  const catalog = ".agents/skills/tuki-anti-patterns/";
  const index = await readFile(new URL(catalog + "SKILL.md", root), "utf8");
  for (const name of await readdir(new URL(catalog + "references/", root))) {
    if (!name.endsWith(".md")) continue;
    const path = catalog + "references/" + name;
    assert.ok(index.includes("](references/" + name + ")"), "Unlinked reference " + path);
    assert.ok(
      declared.some((input) => posix.matchesGlob(path, input)),
      "Missing input " + path,
    );
    documents.push(path);
  }
  for (const path of documents) {
    const file = new URL(path, root);
    const text = await readFile(file, "utf8").catch(() => assert.fail("Missing " + path));
    if (path === "README.md" || path === "DEVELOPMENT.md") {
      const heading = path === "README.md" ? "How it fits together" : "Architecture and storage";
      const inventory = text.split("## " + heading)[1]?.split(/^## /m)[0];
      for (const app of packages.filter((pkg) => pkg.startsWith("apps/")))
        assert.ok(inventory?.includes("](" + app + ")"), path + " must list " + app);
    }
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
    for (const [, link = "", anchor] of text.matchAll(/\]\(([^)#\s]*)(?:#([^)\s]*))?\)/g)) {
      assert.ok(link || anchor, path + " has an empty link");
      if (/^[a-z]+:/i.test(link)) continue;
      const target = new URL(link, file);
      await access(target).catch(() => assert.fail(path + " links to a missing " + link));
      // Only Markdown anchors are read. The docs build checks the anchors of .mdx pages.
      if (!anchor || !target.pathname.endsWith(".md")) continue;
      const read = target.href.slice(root.href.length);
      assert.ok(
        declared.some((input) => posix.matchesGlob(read, input)),
        path + " reads " + read + " for an anchor. Declare it in the repository inputs.",
      );
      assert.ok(
        headingAnchors(await readFile(target, "utf8")).has(anchor),
        path + " links to a missing " + read + "#" + anchor,
      );
    }
  }
});

function linksToReleases(markdown: string) {
  const links = [...markdown.matchAll(/\[GitHub Releases\]\(([^)\r\n]*)\)/g)];
  return (
    links.length > 0 &&
    links.every(([, destination]) => destination === "https://github.com/celium-io/tuki/releases")
  );
}

test("the releases URL must be the link destination, even when another link is correct", () => {
  const url = "https://github.com/celium-io/tuki/releases";
  const link = (target: string) => `[GitHub Releases](${target})`;
  assert.equal(linksToReleases(url), false);
  assert.equal(linksToReleases(link("https://example.org/?next=" + url)), false);
  assert.equal(linksToReleases(link(url) + " " + link(url + "/other")), false);
});

test("readers without a package are sent to a source build", async () => {
  const guide = (page: string) =>
    readFile(new URL("apps/docs/src/content/docs/" + page + ".mdx", root), "utf8");
  // The guides once sent everyone to releases that only repository members could open.
  const [readme, install, headless, cli] = await Promise.all([
    readFile(new URL("README.md", root), "utf8"),
    guide("nightly"),
    guide("guides/headless"),
    guide("reference/cli"),
  ]);
  const at = install.indexOf("## Run from source");
  const [packages, source] = [install.slice(0, at), install.slice(at)];
  assert.ok(at > 0, "Keep the source build on the install page");
  for (const text of [readme, packages]) {
    assert.ok(linksToReleases(text), "Link GitHub Releases directly to the Tuki releases page");
    assert.doesNotMatch(text, /no public downloads yet/i);
  }
  assert.ok(
    packages.includes("(#run-from-source)") &&
      packages.indexOf("(#run-from-source)") < packages.indexOf("## Check and install"),
    "Offer the source build before the package steps",
  );
  for (const text of [readme, source]) {
    assert.equal(
      text.match(/^ *git clone https:\/\/github\.com\/celium-io\/tuki\.git$/gm)?.length,
      2,
      "Give both shells the public clone address",
    );
    // Two builds once raced to install the pinned Rust on a new computer and both failed.
    assert.equal(
      text.match(/moon setup\n\s*rustup toolchain install\n/g)?.length,
      2,
      "Install the pinned Rust before the first build",
    );
    // A clean Windows computer blocks pnpm's launcher scripts, and the README once skipped the clone.
    const windows = text.match(/```powershell\n[\s\S]+?```/)?.[0].replace(/^ +/gm, "");
    assert.match(
      windows ?? "",
      /^```powershell\nSet-ExecutionPolicy -Scope Process RemoteSigned -Force\ngit clone https:\/\/github\.com\/celium-io\/tuki\.git\nSet-Location tuki\nmoon setup\n/,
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
  const update = cli.split("## Update the CLI")[1]!.split("tuki update")[0]!;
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

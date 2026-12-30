import assert from "node:assert/strict";
import { test } from "node:test";
import { activity, activityTitle, type ActivitySource } from "./activity.ts";
import { projectChoices, projectLabels } from "./projects.ts";

const thread = (id: string, fields: Partial<ActivitySource> = {}): ActivitySource => ({
  id,
  title: "Thread " + id,
  updated: 1,
  ...fields,
});
const list = (...threads: ActivitySource[]) =>
  activity(Object.fromEntries(threads.map((each) => [each.id, each])));

test("what needs an answer comes first, then what runs, then the newest", () => {
  const { recent, ...counts } = list(
    thread("old"),
    thread("new", { updated: 9 }),
    thread("done", { updated: 5, completedTurn: "turn" }),
    thread("runs", { busy: true }),
    thread("asks", { waiting: true, busy: true }),
  );
  assert.deepEqual(
    recent.map(({ id }) => id),
    ["asks", "runs", "new", "done", "old"],
  );
  assert.deepEqual(counts, { running: 1, waiting: 1, completed: 1 });
});

test("put away conversations return only when they need an answer", () => {
  const settled = { organization: { type: "settled" } } as const;
  const { recent, waiting } = list(
    thread("archived", { archived: true, waiting: true }),
    thread("side", { sideChat: true }),
    thread("asking side", { sideChat: true, waiting: true }),
    thread("draft", { transient: true }),
    thread("settled", settled),
    thread("returned", { ...settled, waiting: true }),
  );
  assert.deepEqual(
    recent.map(({ id }) => id),
    ["asking side", "returned"],
  );
  assert.equal(waiting, 2);
});

test("long titles end between characters", () => {
  const title = activityTitle(thread("a", { title: "🌿".repeat(200) }));
  assert.equal(title, "🌿".repeat(79) + "…");
  assert.equal(activityTitle(thread("a", { title: "" })), "New thread");
});

test("unused checkouts stay out of project choices until referenced", () => {
  const projects = ["garden", "used", "scheduled", "workflow", "unused"];
  const projectFolders = projects.map((root) => ({
    root,
    name: "Garden",
    id: "p",
    primary: root === "garden",
    kind: root === "garden" ? ("external" as const) : ("worktree" as const),
  }));
  assert.deepEqual(
    projectChoices({
      projects,
      projectFolders,
      threads: { one: { workspace: "used" } },
      schedules: [{ spec: { root: "scheduled" } }],
      workflows: [{ root: "workflow" }],
    }),
    projects.slice(0, 4),
  );
});

test("same-name projects show the shortest distinguishing parent path", () => {
  const folders = ["/east/code/map", "/west/code/map", "/west/other"].map((root, index) => ({
    id: String(index),
    root,
    kind: "external" as const,
    primary: true,
    name: index === 2 ? "other" : "map",
  }));
  assert.equal(projectLabels(folders, {})(folders[0]!.root), "map · east/code");
  assert.equal(projectLabels(folders, {})(folders[1]!.root), "map · west/code");
  assert.equal(projectLabels(folders, {})(folders[2]!.root), "other");
  assert.equal(projectLabels(folders, { "/east/code/map": "Trails" })(folders[1]!.root), "map");
});

test("compact labels follow each host's renamed projects and linked checkouts", () => {
  const title = "Orchard".repeat(10);
  const north = { id: "one", root: "C:\\North\\trees", name: "trees", title, primary: true };
  const south = { ...north, id: "two", root: "C:\\South\\trees" };
  const linked = { ...north, primary: false, root: "/spring/preview" };
  const other = { ...linked, root: "/fall/preview" };
  const label = projectLabels([north, south, linked, other], {}, "compact");
  assert.equal(label(north.root), "North · " + title);
  assert.equal(label(south.root), "South · " + title);
  assert.equal(label(linked.root), "spring · preview · North · " + title);
  assert.equal(label(other.root), "fall · preview · North · " + title);
  assert.equal(projectLabels([north], {}, "compact")(north.root), title);
  const alias = { ...north, id: "three", root: "/other/Garden", title: "North · " + title };
  const branch = { ...linked, id: alias.id, root: "/other/preview" };
  const collision = projectLabels([branch, alias, linked, north, south], {}, "compact");
  assert.equal(collision(branch.root), "preview · Garden · North · " + title);
  assert.equal(collision(linked.root), "preview · North · " + title);
  assert.equal(collision(alias.root), "Garden · North · " + title);
  assert.equal(collision(north.root), "North · " + title);
  assert.equal(
    projectLabels([{ ...alias, title: "No Project" }], {}, "compact")(alias.root),
    "Garden · No Project",
  );
  const sibling = { ...south, root: "C:\\North\\grove" };
  const renamed = projectLabels([north, sibling], {}, "compact");
  assert.equal(renamed(north.root), "trees · " + title);
  assert.equal(renamed(sibling.root), "grove · " + title);
});

test("a project keeps its chosen name and a worktree says which project it belongs to", () => {
  const folders = [
    { id: "p", name: "garden", root: "/work/garden", primary: true },
    { id: "p", name: "garden", root: "/trees/spring", primary: false },
  ];
  assert.equal(projectLabels(folders, {})("/work/garden"), "garden");
  assert.equal(
    projectLabels(folders, { "/work/garden": "My garden" })("/trees/spring"),
    "My garden / spring",
  );
  assert.equal(projectLabels(undefined, {})("C:\\work\\maps"), "maps");
});

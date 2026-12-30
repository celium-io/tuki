import type { MutationSuite } from "../mutation-case.ts";

export const draft: MutationSuite = {
  name: "draft",
  node: [
    {
      root: "libs/client",
      file: "src/automation/workflows/workflowDraft.ts",
      spec: "src/automation/workflows/workflowDraft.test.ts",
      name: "renaming a step rewrites all references in order and leaves the source intact",
      from: "input === original.id ? id : input",
      to: "input",
      message: "renamed workflow inputs",
      imports: ["src/platform/session.ts"],
    },
    {
      root: "libs/client",
      file: "src/chat/planComments.ts",
      spec: "src/chat/planComments.test.ts",
      name: "only the same ordered plan can keep comments current across progress updates",
      from: "step.content === after[index]?.content",
      to: "true",
      message: "never retarget a plan comment",
    },
  ],
};

export const diagrams: MutationSuite = {
  name: "diagrams",
  node: [
    {
      root: "libs/client",
      file: "src/chat/diagram.ts",
      spec: "src/chat/diagram.test.ts",
      name: "only visible diagrams reach a worker and cancelled rows cannot publish",
      from: "!entries.at(-1)?.isIntersecting",
      to: "false",
      message: "hidden rows must not start the renderer",
    },
  ],
};

const diffProgressFiles = {
  root: "libs/client",
  file: "src/workspace/diffProgress.ts",
  spec: "src/workspace/diffProgress.test.ts",
};

export const diffProgress: MutationSuite = {
  name: "diff-progress",
  node: [
    {
      ...diffProgressFiles,
      name: "review follows the displayed groups and wraps to a skipped working diff",
      from: 'includeUntracked && change.revision === "untracked"',
      to: '!includeUntracked && change.revision === "untracked"',
      message: "untracked files skipped during review",
    },
    {
      ...diffProgressFiles,
      name: "root files stay in place and Next unread follows the displayed folders",
      from: "if (!folder) {",
      to: "if (false) {",
      message: "root files displaced a folder",
    },
    {
      ...diffProgressFiles,
      name: "only the exact verified diff counts and a stale check preserves a newer mark",
      from: 'saved === version && version !== ""',
      to: 'version !== ""',
      message: "changed diff counted",
    },
  ],
};

const scoresFiles = {
  root: "libs/client",
  file: "src/chat/codingScores.ts",
  spec: "src/chat/codingScores.test.ts",
  imports: ["src/chat/modelChoices.ts", "src/chat/publicCatalog.ts"],
};

export const scores: MutationSuite = {
  name: "scores",
  node: [
    {
      ...scoresFiles,
      name: "a score needs the exact model and version, whichever way an agent names it",
      from: "/\\d/.test(named) || ",
      to: "",
      message: "no score for an unscored version in the name",
    },
    {
      ...scoresFiles,
      name: "a score needs the exact model and version, whichever way an agent names it",
      from: 'if (id !== "default" && own !== named.split("-")[0]) return;',
      to: "",
      message: "no score for a namespaced alias",
    },
    {
      ...scoresFiles,
      name: "coding scores work offline, refresh daily and survive a damaged file",
      from: "cells.length !== columns.length || ",
      to: "",
      message: "kept the scores after",
    },
  ],
};

const sketchImports = [
  "src/host/host.ts",
  "src/host/preferences.ts",
  "src/model/activity.ts",
  "src/model/attention.ts",
  "src/model/automationHistory.ts",
  "src/model/chatLabels.ts",
  "src/model/home.ts",
  "src/model/model.ts",
  "src/platform/preferences.ts",
  "src/platform/session.ts",
];

const sharedImports = [
  ...sketchImports,
  "src/whiteboard/shapes.ts",
  "src/whiteboard/shared.ts",
  "src/whiteboard/sketches.ts",
];

export const whiteboard: MutationSuite = {
  name: "whiteboard",
  node: [
    {
      root: "libs/client",
      file: "src/whiteboard/sketches.ts",
      spec: "src/whiteboard/sketches.test.ts",
      imports: sketchImports,
      name: "side chat cleanup requires both board records to be absent on this device",
      from: "return prefixes.some(",
      to: "return [sharedPrefix].some(",
      message: "keep the side chat with a private sketch",
    },
    {
      root: "libs/client",
      file: "src/whiteboard/sketches.ts",
      spec: "src/whiteboard/sketches.test.ts",
      imports: sketchImports,
      name: "another window's newer sketch survives until someone chooses",
      from: 'if (localStorage.getItem(name) !== saved) return "changed";',
      to: "",
      message: "an older window must not replace a newer sketch",
    },
    {
      root: "libs/client",
      file: "src/whiteboard/sketches.ts",
      spec: "src/whiteboard/sketches.test.ts",
      imports: sketchImports,
      name: "a late save cannot bring back the sketch of a deleted thread",
      from: "if (!dirty || !threadExists(host, id)) return;",
      to: "if (!dirty) return;",
      message: "a deleted thread must stay without a sketch",
    },
    {
      root: "libs/client",
      file: "src/whiteboard/sketches.ts",
      spec: "src/whiteboard/sketches.test.ts",
      imports: sketchImports,
      name: "a pending sketch save survives hiding its project",
      from: "!!threads[id] || !!hiddenThreadIds?.has(id)",
      to: "!!threads[id]",
      message: "hiding a project must preserve a pending sketch edit",
    },
    {
      root: "libs/client",
      file: "src/whiteboard/sketches.ts",
      spec: "src/whiteboard/sketches.test.ts",
      imports: sketchImports,
      name: "a local reconnect cannot sweep sketches on a paired host or another pairing",
      from: 'JSON.stringify([pairing, host.id]) + ":"',
      to: "JSON.stringify([pairing, host.id])",
      message: "Local cleanup must preserve a live paired sketch",
    },
    {
      root: "libs/client",
      file: "src/whiteboard/sketches.ts",
      spec: "src/whiteboard/sketches.test.ts",
      imports: sketchImports,
      name: "revoking a pairing clears only its direct and linked sketches",
      from: "owned.some((own) => name.startsWith(own))",
      to: "prefixes.some((own) => name.startsWith(own))",
      message: "Revocation must preserve another pairing",
    },
    {
      root: "libs/client",
      file: "src/whiteboard/shared.ts",
      spec: "src/whiteboard/shared.test.ts",
      imports: sharedImports,
      name: "a save that meets a newer drawing becomes a conflict",
      from: "if (untouched) return send(",
      to: "if (elements) return send(",
      message: "a retry must not replace a newer drawing",
    },
    {
      root: "libs/client",
      file: "src/whiteboard/shared.ts",
      spec: "src/whiteboard/shared.test.ts",
      imports: sharedImports,
      name: "unsaved edits return after a restart and never hide a newer drawing",
      from: "conflict: unsaved.drawing === view.drawing ? undefined : view,",
      to: "",
      message: "restored edits must not hide a newer drawing",
    },
    {
      root: "libs/client",
      file: "src/whiteboard/shared.ts",
      spec: "src/whiteboard/shared.test.ts",
      imports: sharedImports,
      name: "unsaved edits open again while the owner's drawing cannot be read",
      from: "if (state.open || !unsaved) return {};",
      to: "if (unsaved || !unsaved) return {};",
      message: "Unsaved edits must open while the owner is away",
    },
    {
      root: "libs/client",
      file: "src/whiteboard/sketches.ts",
      spec: "src/whiteboard/shared.test.ts",
      imports: sharedImports,
      name: "two windows keep their own unsaved edits",
      from: "stored.version !== known;",
      to: "false;",
      message: "One window must not replace the edits of another",
    },
    {
      root: "libs/client",
      file: "src/whiteboard/sketches.ts",
      spec: "src/whiteboard/shared.test.ts",
      imports: sharedImports,
      name: "windows that cannot store their edits leave the stored ones alone",
      from: "const written = other && !!open === !!stored.open;",
      to: "const written = false;",
      message: "Windows must not wake each other with the same edits",
    },
  ],
};

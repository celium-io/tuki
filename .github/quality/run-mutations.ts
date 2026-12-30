// Remove one operation at a time from disposable copies of the real modules.
// A compile error, missing fixture or renamed test must never count as a kill.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, homedir, totalmem } from "node:os";
import { isMainThread } from "node:worker_threads";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { taskTemp } from "./clean.ts";
import {
  integrationSuites,
  mutationShards,
  mutationWorkers,
  manualDrafts,
  threadActions,
  promptRecovery,
  promptRewind,
  capacity,
  schedules,
  workflowActions,
} from "./mutations.ts";
import { localMutations } from "./plan.ts";
import {
  lockMutationTarget,
  mutationEnvironment,
  mutationJobs,
  startMutationWorker,
  resetMutationWorkspaceArtifacts,
  verifyClientMutation,
} from "./mutation-target.ts";

const args = process.argv.slice(2);
const all = mutationShards().join(" ").split(" ");
const selection =
  args.length === 1 && args[0] === "affected"
    ? localMutations().flatMap((shard) => shard.split(" "))
    : args.length
      ? args
      : all;
for (const name of selection) assert.ok(all.includes(name), "Unknown mutation suite " + name);
if (isMainThread) console.log("Mutation suites:", selection.length ? selection.join(", ") : "none");
const cpus = availableParallelism();
const temp = taskTemp();
const {
  primary: requested,
  secondary,
  jobs,
  otherJobs,
} = mutationWorkers(
  selection,
  mutationJobs(
    process.env.CARGO_BUILD_JOBS,
    cpus,
    process.env.CARGO_HOME ?? join(homedir(), ".cargo"),
    temp,
  ),
  cpus,
  totalmem() / 2 ** 30,
);
await using _other = secondary.length
  ? startMutationWorker(import.meta.filename, secondary, otherJobs)
  : null;
if (secondary.length) process.env.CARGO_BUILD_JOBS = String(jobs);
const remaining = new Set(requested);
function selected(name: string) {
  assert.ok(all.includes(name), "Unregistered mutation suite " + name);
  remaining.delete(name);
  return requested.includes(name);
}

using copy = mkdtempDisposableSync(join(temp, "tuki-mutations-"));
writeFileSync(join(copy.path, "running.json"), JSON.stringify({ pid: process.pid }));

// A killed run must not leave source copies inside a package. Link only its dependencies.
function exerciseNodeMutation({
  group,
  root,
  file,
  spec,
  name,
  from,
  to,
  message,
  imports = [],
}: Record<"group" | "root" | "file" | "spec" | "name" | "from" | "to" | "message", string> & {
  imports?: string[];
}) {
  if (!selected(group)) return;
  using draft = mkdtempDisposableSync(join(copy.path, "node-"));
  const modules = resolve(root, "node_modules");
  // With administrator rights pnpm writes relative links, which Windows resolves against
  // the wrong folder when they are reached through a junction. Link each real package.
  for (const name of existsSync(modules) ? readdirSync(modules) : [])
    for (const path of name.startsWith("@")
      ? readdirSync(join(modules, name)).map((child) => join(name, child))
      : name.startsWith(".")
        ? []
        : [name]) {
      const link = join(draft.path, "node_modules", path);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(realpathSync(join(modules, path)), link, "junction");
    }
  for (const path of [file, spec, ...imports]) cpSync(join(root, path), join(draft.path, path));
  const source = join(draft.path, file);
  const original = readFileSync(source, "utf8");
  assert.equal(original.split(from).length, 2, "Update mutation target for " + file);
  for (const mutated of [false, true]) {
    if (mutated) writeFileSync(source, original.replace(from, to));
    const result = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=tap", "--test-name-pattern=^" + name + "$", spec],
      { cwd: draft.path, encoding: "utf8" },
    );
    if (result.error) throw result.error;
    const lines = result.stdout.split(/\r?\n/);
    if (
      result.status !== (mutated ? 1 : 0) ||
      !lines.includes((mutated ? "not ok" : "ok") + " 1 - " + name) ||
      !lines.includes("# tests 1") ||
      !lines.includes(mutated ? "# fail 1" : "# pass 1") ||
      (mutated && (!result.stdout.includes("ERR_ASSERTION") || !result.stdout.includes(message)))
    ) {
      console.error(result.stdout, result.stderr);
      throw new Error("Expected only the mutation to trip the assertion for " + file);
    }
    console.log((mutated ? "Detected omitted operation in " : "Baseline passed for ") + file);
  }
}

exerciseNodeMutation({
  group: "diagrams",
  root: "libs/client",
  file: "src/chat/diagram.ts",
  spec: "src/chat/diagram.test.ts",
  name: "only visible diagrams reach a worker and cancelled rows cannot publish",
  from: "!entries.at(-1)?.isIntersecting",
  to: "false",
  message: "hidden rows must not start the renderer",
});

exerciseNodeMutation({
  group: "draft",
  root: "libs/client",
  file: "src/automation/workflows/workflowDraft.ts",
  spec: "src/automation/workflows/workflowDraft.test.ts",
  name: "renaming a step rewrites all references in order and leaves the source intact",
  from: "input === original.id ? id : input",
  to: "input",
  message: "renamed workflow inputs",
  imports: ["src/platform/session.ts"],
});

const sketchImports = [
  "src/host/host.ts",
  "src/host/preferences.ts",
  "src/model/activity.ts",
  "src/model/attention.ts",
  "src/model/automationHistory.ts",
  "src/model/home.ts",
  "src/model/model.ts",
  "src/platform/preferences.ts",
  "src/platform/session.ts",
];
for (const change of [
  {
    name: "another window's newer sketch survives until someone chooses",
    from: 'if (localStorage.getItem(name) !== saved) return "changed";',
    to: "",
    message: "an older window must not replace a newer sketch",
  },
  {
    name: "a late save cannot bring back the sketch of a deleted thread",
    from: "if (!dirty || !threadExists(host, id)) return;",
    to: "if (!dirty) return;",
    message: "a deleted thread must stay without a sketch",
  },
  {
    name: "a pending sketch save survives hiding its project",
    from: "!!threads[id] || !!hiddenThreadIds?.has(id)",
    to: "!!threads[id]",
    message: "hiding a project must preserve a pending sketch edit",
  },
  {
    name: "a local reconnect cannot sweep sketches on a paired host or another pairing",
    from: 'JSON.stringify([pairing, host.id]) + ":"',
    to: "JSON.stringify([pairing, host.id])",
    message: "Local cleanup must preserve a live paired sketch",
  },
  {
    name: "revoking a pairing clears only its direct and linked sketches",
    from: "owned.some((own) => name.startsWith(own))",
    to: "prefixes.some((own) => name.startsWith(own))",
    message: "Revocation must preserve another pairing",
  },
])
  exerciseNodeMutation({
    group: "whiteboard",
    root: "libs/client",
    file: "src/whiteboard/sketches.ts",
    spec: "src/whiteboard/sketches.test.ts",
    imports: sketchImports,
    ...change,
  });
for (const change of [
  {
    name: "a save that meets a newer drawing becomes a conflict",
    from: "if (untouched) return send(",
    to: "if (elements) return send(",
    message: "a retry must not replace a newer drawing",
  },
  {
    name: "unsaved edits return after a restart and never hide a newer drawing",
    from: "conflict: unsaved.drawing === view.drawing ? undefined : view,",
    to: "",
    message: "restored edits must not hide a newer drawing",
  },
  {
    name: "unsaved edits open again while the owner's drawing cannot be read",
    from: "if (state.open || !unsaved) return {};",
    to: "if (unsaved || !unsaved) return {};",
    message: "Unsaved edits must open while the owner is away",
  },
  {
    name: "two windows keep their own unsaved edits",
    file: "src/whiteboard/sketches.ts",
    from: "stored.version !== known;",
    to: "false;",
    message: "One window must not replace the edits of another",
  },
  {
    name: "windows that cannot store their edits leave the stored ones alone",
    file: "src/whiteboard/sketches.ts",
    from: "const written = other && !!open === !!stored.open;",
    to: "const written = false;",
    message: "Windows must not wake each other with the same edits",
  },
])
  exerciseNodeMutation({
    group: "whiteboard",
    root: "libs/client",
    file: "src/whiteboard/shared.ts",
    spec: "src/whiteboard/shared.test.ts",
    imports: [
      ...sketchImports,
      "src/whiteboard/shapes.ts",
      "src/whiteboard/shared.ts",
      "src/whiteboard/sketches.ts",
    ],
    ...change,
  });

exerciseNodeMutation({
  group: "diff-progress",
  root: "libs/client",
  file: "src/workspace/diffProgress.ts",
  spec: "src/workspace/diffProgress.test.ts",
  name: "review follows the displayed groups and wraps to a skipped working diff",
  from: 'includeUntracked && change.revision === "untracked"',
  to: '!includeUntracked && change.revision === "untracked"',
  message: "untracked files skipped during review",
});
exerciseNodeMutation({
  group: "diff-progress",
  root: "libs/client",
  file: "src/workspace/diffProgress.ts",
  spec: "src/workspace/diffProgress.test.ts",
  name: "root files stay in place and Next unread follows the displayed folders",
  from: "if (!folder) {",
  to: "if (false) {",
  message: "root files displaced a folder",
});
exerciseNodeMutation({
  group: "diff-progress",
  root: "libs/client",
  file: "src/workspace/diffProgress.ts",
  spec: "src/workspace/diffProgress.test.ts",
  name: "only the exact verified diff counts and a stale check preserves a newer mark",
  from: 'saved === version && version !== ""',
  to: 'version !== ""',
  message: "changed diff counted",
});

exerciseNodeMutation({
  group: "draft",
  root: "libs/client",
  file: "src/chat/planComments.ts",
  spec: "src/chat/planComments.test.ts",
  name: "only the same ordered plan can keep comments current across progress updates",
  from: "step.content === after[index]?.content",
  to: "true",
  message: "never retarget a plan comment",
});

const scores = {
  group: "scores",
  root: "libs/client",
  file: "src/chat/codingScores.ts",
  spec: "src/chat/codingScores.test.ts",
  imports: ["src/chat/modelChoices.ts", "src/chat/publicCatalog.ts"],
  name: "a score needs the exact model and version, whichever way an agent names it",
};
exerciseNodeMutation({
  ...scores,
  from: "/\\d/.test(named) || ",
  to: "",
  message: "no score for an unscored version in the name",
});
exerciseNodeMutation({
  ...scores,
  from: 'if (id !== "default" && own !== named.split("-")[0]) return;',
  to: "",
  message: "no score for a namespaced alias",
});
exerciseNodeMutation({
  ...scores,
  name: "coding scores work offline, refresh daily and survive a damaged file",
  from: "cells.length !== columns.length || ",
  to: "",
  message: "kept the scores after",
});

exerciseNodeMutation({
  group: "web-host",
  root: "apps/web",
  file: "host.ts",
  spec: "host.test.ts",
  name: "only the paired listener serves the phone entry",
  from: `page.replace("<html ", '<html data-paired="true" ')`,
  to: "page",
  message: "paired page missing marker",
});

exerciseNodeMutation({
  group: "web-host",
  root: "apps/web",
  file: "host.ts",
  spec: "host.test.ts",
  name: "a paired listener keeps its configured port when it matches the saved local port",
  from: "phoneUnavailable: current.phoneUnavailable,",
  to: "phoneUnavailable: false,",
  message: "reuse must preserve the phone outage",
});

exerciseNodeMutation({
  group: "web-host",
  root: "apps/web",
  file: "host.ts",
  spec: "host.test.ts",
  name: "the local web port survives restarts and a temporary conflict",
  from: "if (!preferred) {",
  to: "{",
  message: "keep the original port for recovery",
});

exerciseNodeMutation({
  group: "watch",
  root: "apps/mobile",
  file: "watch.ts",
  spec: "watch.test.ts",
  imports: ["status.ts"],
  name: "a connection lost in sleep is replaced before a message is sent",
  from: "await probe();",
  to: "",
  message: "ask the computer before sending over an old connection",
});

exerciseNodeMutation({
  group: "watch",
  root: "apps/mobile",
  file: "watch.ts",
  spec: "watch.test.ts",
  imports: ["status.ts"],
  name: "Allow is offered only beside the complete command",
  from: "canAllow: whole && ",
  to: "canAllow: ",
  message: "never allow a command that is only partly shown",
});

exerciseNodeMutation({
  group: "watch",
  root: "apps/mobile",
  file: "watch.ts",
  spec: "watch.test.ts",
  imports: ["status.ts"],
  name: "Allow is offered only beside the complete command",
  from: "end >= 0 && !visible",
  to: "false && !visible",
  message: "never allow a command that is only partly shown",
});

exerciseNodeMutation({
  group: "watch",
  root: "apps/mobile",
  file: "watch.ts",
  spec: "watch.test.ts",
  imports: ["status.ts"],
  name: "Allow is offered only beside the complete command",
  from: "request.hasInput === true &&",
  to: "",
  message: "never allow a command that is only partly shown",
});

exerciseNodeMutation({
  group: "watch",
  root: "apps/mobile",
  file: "watch.ts",
  spec: "watch.test.ts",
  imports: ["status.ts"],
  name: "the complete watch view fits without clipping an approval or a project path",
  from: "let bytes = utf8Bytes(json);",
  to: "let bytes = json.length;",
  message: "fit the entire watch reply",
});

exerciseNodeMutation({
  group: "watch",
  root: "apps/mobile",
  file: "watch.ts",
  spec: "watch.test.ts",
  imports: ["status.ts"],
  name: "a watch reply stays with the provider and handoff it was written for",
  from: "event.destination !== current.destination",
  to: "false",
  message: "a stale reply must never reach another session",
});

exerciseNodeMutation({
  group: "speech",
  root: "apps/desktop",
  file: "src/main/speech-models.ts",
  spec: "src/main/speech-models.test.ts",
  imports: ["src/main/audio.ts", "src/main/speech-engine.ts"],
  name: "an oversized speech download waits for the file to open before reading",
  from: 'await once(output, "open");',
  to: "",
  message: "open the speech file before reading",
});

exerciseNodeMutation({
  group: "speech",
  root: "apps/desktop",
  file: "src/main/dictation.ts",
  spec: "src/main/dictation.test.ts",
  imports: ["src/main/audio.ts", "src/main/live-preview.ts"],
  name: "hiding the window keeps the words and switching off drops them",
  from: 'win.on("hide", () => active?.finish());',
  to: "",
  message: "hiding the window must end the recording",
});

exerciseNodeMutation({
  group: "speech",
  root: "apps/desktop",
  file: "src/main/dictation.ts",
  spec: "src/main/dictation.test.ts",
  imports: ["src/main/audio.ts", "src/main/live-preview.ts"],
  name: "desktop dictation limits capture to a focused main frame and ends on navigation",
  from: "        close();\n",
  to: "",
  message: "every ending must close the microphone",
});

exerciseNodeMutation({
  group: "speech",
  root: "apps/desktop",
  file: "src/main/dictation.ts",
  spec: "src/main/dictation.test.ts",
  imports: ["src/main/audio.ts", "src/main/live-preview.ts"],
  name: "desktop dictation limits capture to a focused main frame and ends on navigation",
  from: 'dir = await mkdtemp(join(tmpdir(), "tuki-speech-"));\n      signal.throwIfAborted();',
  to: 'dir = await mkdtemp(join(tmpdir(), "tuki-speech-"));',
  message: "a cancelled start must never open the microphone",
});

exerciseNodeMutation({
  group: "speech",
  root: "apps/desktop",
  file: "src/main/live-preview.ts",
  spec: "src/main/live-preview.test.ts",
  imports: ["src/main/audio.ts"],
  name: "words appear while speaking and a pause keeps the sentence",
  from: "chunks = chunks.slice(count);",
  to: "chunks = [];",
  message: "words spoken during a reading must not be lost",
});

exerciseNodeMutation({
  group: "speech",
  root: "apps/desktop",
  file: "src/main/speech-engine.ts",
  spec: "src/main/speech-engine.test.ts",
  name: "recordings share one loaded model until dictation goes quiet",
  from: "timer = setTimeout(() => void unload(), idle);",
  to: "",
  message: "an idle model must release its memory",
});

exerciseNodeMutation({
  group: "speech",
  root: "apps/desktop",
  file: "src/main/speech-engine.ts",
  spec: "src/main/speech-engine.test.ts",
  name: "unloading stops a process that is still starting",
  from: 'child.once("spawn", () => child.kill())',
  to: "void 0",
  message: "a process that starts late must still stop",
});

exerciseNodeMutation({
  group: "speech",
  root: "apps/desktop",
  file: "src/main/speech-models.ts",
  spec: "src/main/speech-models.test.ts",
  imports: ["src/main/audio.ts", "src/main/speech-engine.ts"],
  name: "a prepared graphics card transcribes alone, and the processor repeats what it fails",
  from: "processor = onProcessor(root, id, dir, samples, hints, active);",
  to: "processor = new Promise(() => {});",
  message: "a driver failure must not lose the recording",
});

exerciseNodeMutation({
  group: "speech",
  root: "libs/client",
  file: "src/chat/spokenWords.ts",
  spec: "src/chat/spokenWords.test.ts",
  name: "ordinary sentences stay as they were spoken",
  from: "if (!isFile && !(match.own && spokenAs(match.name, said))) continue;",
  to: "",
  message: "a name from the chat must not join ordinary words",
});

exerciseNodeMutation({
  group: "speech",
  root: "libs/client",
  file: "src/chat/tidySpeech.ts",
  spec: "src/chat/tidySpeech.test.ts",
  name: "words that carry meaning stay",
  from: 'english > 1 ? "|um(?=[,.…])" : ""',
  to: '"|um(?=[,.…])"',
  message: "tidying must not drop a real word",
});

exerciseNodeMutation({
  group: "speech",
  root: "libs/client",
  file: "src/chat/dictationKey.ts",
  spec: "src/chat/dictationKey.test.ts",
  name: "a tap toggles dictation, a hold ends on release and one composer records at a time",
  from: "if (finish && composer?.recording()) composer.finish();",
  to: "",
  message: "letting go finishes a held recording",
});

exerciseNodeMutation({
  group: "stories",
  root: "apps/desktop",
  file: "tests/story-states.ts",
  spec: "tests/story-states.test.ts",
  name: "comparison retry attaches the original frames together and in order",
  from: 'frame: "after"',
  to: 'frame: "before"',
  message: "Attach both frames in one edit",
});

exerciseNodeMutation({
  group: "stories",
  root: "apps/desktop",
  file: "tests/story-states.ts",
  spec: "tests/story-states.test.ts",
  name: "a rejected folder keeps the quoted input while submitting the unquoted path",
  from: "result.retained,",
  to: '"\\"C:/Projects/Trail maps\\"",',
  message: "Missing expected exception",
});

exerciseNodeMutation({
  group: "stories",
  root: "apps/desktop",
  file: "tests/story-states.ts",
  spec: "tests/story-states.test.ts",
  name: "copy feedback precedes reset and copying preserves Markdown",
  from: "result.feedback,",
  to: '"Copied",',
  message: "Missing expected exception",
});

exerciseNodeMutation({
  group: "stories",
  root: "apps/desktop",
  file: "tests/story-states.ts",
  spec: "tests/story-states.test.ts",
  name: "search scrolls inside the code block",
  from: "result.codeScroll > 0",
  to: "result.codeScroll >= 0",
  message: "Missing expected exception",
});

exerciseNodeMutation({
  group: "stories",
  root: "apps/desktop",
  file: "tests/story-states.ts",
  spec: "tests/story-states.test.ts",
  name: "the diagram fits the window and shows its own source",
  from: "result.source,",
  to: '"flowchart LR\\nA[Survey] --> B[Review]",',
  message: "Missing expected exception",
});

exerciseNodeMutation({
  group: "stories",
  root: "apps/desktop",
  file: "tests/story-states.ts",
  spec: "tests/story-states.test.ts",
  name: "the diagram fits the window and shows its own source",
  from: "result.fit,",
  to: '"true",',
  message: "Missing expected exception",
});

exerciseNodeMutation({
  group: "stories",
  root: "apps/desktop",
  file: "tests/story-states.ts",
  spec: "tests/story-states.test.ts",
  name: "approval status and cancellation belong to the file request",
  from: "result.approvalStatus,",
  to: '"Waiting for approval",',
  message: "Missing expected exception",
});

exerciseNodeMutation({
  group: "stories",
  root: "apps/desktop",
  file: "tests/story-states.ts",
  spec: "tests/story-states.test.ts",
  name: "approval status and cancellation belong to the file request",
  from: 'requestId: "file", optionId: null',
  to: 'requestId: "file", optionId: "allow"',
  message: "Cancel only the file request",
});

exerciseNodeMutation({
  group: "stories",
  root: "apps/desktop",
  file: "tests/story-states.ts",
  spec: "tests/story-states.test.ts",
  name: "identical upload errors must exercise separate file and byte limits",
  from: "[9 * 1024 * 1024]",
  to: "[4]",
  message: "Select one large file",
});

const providers = "providers::provider_changes_refresh_the_effective_route_in_both_versions";
const sessions = "sessions::session_changes_update_the_list_in_both_versions";
const target = resolve(isMainThread ? "target/mutations" : "target/mutations-secondary");
using _targetLock = remaining.size ? lockMutationTarget(target) : null;
for (const path of [
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "apps/cli/Cargo.toml",
  "apps/cli/src",
  "apps/server/Cargo.toml",
  "apps/server/build.rs",
  "apps/server/src",
  "apps/server/tests",
  "libs/testing/peers/capabilities.ts",
  "libs/protocol/Cargo.toml",
  "libs/protocol/src",
])
  cpSync(path, join(copy.path, path), {
    recursive: true,
    filter: (source) => resolve(source) !== resolve("apps/server/tests/integration"),
  });

// Workspace binaries embed the disposable manifest directory. Retain only
// third-party compilation artifacts between invocations, never those binaries.
if (remaining.size) resetMutationWorkspaceArtifacts(copy.path, target);

function exercise(
  test: string,
  label: string,
  failure?: string,
  targetArgs = ["--test", "websocket"],
) {
  const result = spawnSync(
    "cargo",
    ["test", "--locked", "-p", "tuki-server", ...targetArgs, test, "--", "--exact"],
    {
      cwd: copy.path,
      env: mutationEnvironment(target),
      encoding: "utf8",
    },
  );
  if (result.error) throw result.error;
  const baseline = !failure;
  const expected = baseline ? "ok" : "FAILED";
  if (
    !result.stdout.includes("test " + test + " ... " + expected) ||
    (baseline
      ? result.status !== 0
      : result.status !== 101 ||
        !result.stdout.includes("assertion `left == right` failed") ||
        !result.stdout.includes(failure))
  ) {
    console.error(result.stdout, result.stderr);
    throw new Error(label + " did not produce the expected state check");
  }
  console.log(baseline ? label + " baseline passed" : "Detected missing " + label);
}

if (selected("browser-security")) {
  for (const [file, test, label, guard, replacement, message] of [
    [
      "mod.rs",
      "browser::dialogs::tests::popup_click_does_not_take_the_pending_certificate_prompt",
      "pending certificate ownership",
      "if self.requested.is_none() {",
      "if true {",
      "popup click took the pending certificate prompt",
    ],
    [
      "events.rs",
      "browser::dialogs::tests::an_unused_popup_click_expires_on_commit_or_disconnect",
      "popup activation on navigation",
      "tab.clear_activation();",
      "",
      "new document inherited a click",
    ],
    [
      "events.rs",
      "browser::events::tests::refused_popup_resumes_before_it_closes",
      "refused popup request hold",
      'cdp.send(Some(session), "Fetch.enable", json!({}));',
      "",
      "refused a popup out of order",
    ],
    [
      "events.rs",
      "browser::events::tests::refused_popup_resumes_before_it_closes",
      "refused popup resume reply",
      `.call(Some(&session), "Runtime.runIfWaitingForDebugger", json!({}))
                .await;`,
      '.send(Some(&session), "Runtime.runIfWaitingForDebugger", json!({}));',
      "refused a popup out of order",
    ],
    [
      "events.rs",
      "browser::events::tests::failed_popup_creation_resumes_before_it_closes",
      "failed popup close order",
      "detached: true,",
      "detached: false,",
      "refused a popup out of order",
    ],
    [
      "mod.rs",
      "browser::events::tests::desktop_popup_opens_before_its_site_responds",
      "desktop popup shown before its site responds",
      "adopted.as_ref().and_then(|popup| popup.frame.clone()),",
      "Some(main_frame_id(&cdp, &session).await?),",
      "popup waited for its site",
    ],
    [
      "mod.rs",
      "browser::events::tests::desktop_popup_closed_by_its_page_never_becomes_a_tab",
      "closed desktop popup check",
      "!tabs.popups.remove(&id)",
      'tabs.popups.contains("")',
      "closed popup became a tab",
    ],
    [
      "socket.rs",
      "browser::socket::tests::a_slow_desktop_popup_does_not_block_another_viewer",
      "resize during a slow popup",
      "|| item.popup_loading",
      "",
      "a slow popup blocked another viewer",
    ],
    [
      "documents.rs",
      "browser::documents::tests::limits_website_challenges",
      "loopback certificate check",
      "!local || parsed.scheme()",
      "false || parsed.scheme()",
      "non-local certificate exception",
    ],
    [
      "documents.rs",
      "browser::dialogs::tests::website_challenge_belongs_to_one_viewer_and_cannot_be_replayed",
      "private challenge check",
      "c.id == challenge && c.viewer.same_channel(viewer)",
      "c.id == challenge",
      "second viewer answered a website challenge",
    ],
    [
      "socket.rs",
      "browser::socket::tests::late_native_verification_cannot_replace_the_connected_viewer",
      "desktop viewer ordering check",
      "viewer.is_closed() || viewer_id < tabs.native_viewer",
      "viewer.is_closed()",
      "late verification replaced the current desktop viewer",
    ],
    [
      "socket.rs",
      "browser::socket::tests::late_native_verification_cannot_replace_the_connected_viewer",
      "desktop viewer disconnect check",
      "viewer.is_closed() || viewer_id < tabs.native_viewer",
      "viewer_id < tabs.native_viewer",
      "registered a disconnected desktop viewer",
    ],
    [
      "mod.rs",
      "browser::socket::tests::late_native_verification_cannot_replace_the_connected_viewer",
      "desktop relay replacement check",
      "native_viewer: tabs.next_viewer + 1,",
      "native_viewer: 0,",
      "retired relay registered a desktop viewer",
    ],
  ] as const) {
    const path = join(copy.path, "apps/server/src/browser", file);
    const original = readFileSync(path, "utf8");
    assert.equal(original.split(guard).length, 2, "Update mutation target for " + label);
    exercise(test, label, undefined, ["--lib"]);
    writeFileSync(path, original.replace(guard, replacement));
    exercise(test, label, message, ["--lib"]);
    writeFileSync(path, original);
  }
}
if (selected("app-storage")) {
  const path = join(copy.path, "apps/server/src/storage/sqlite/apps.rs");
  const original = readFileSync(path, "utf8");
  const guard = "if app.revision != expected {";
  const test = "storage::sqlite::apps::tests::stale_publisher_cannot_publish_another_editors_draft";
  const label = "app draft revision check";
  assert.equal(original.split(guard).length, 2, "Update mutation target for " + label);
  exercise(test, label, undefined, ["--lib"]);
  writeFileSync(path, original.replace(guard, "if false {"));
  exercise(test, label, "stale publish consumed the newer draft", ["--lib"]);
  writeFileSync(path, original);

  const records = join(copy.path, "apps/server/src/storage/sqlite/apps/records.rs");
  const source = readFileSync(records, "utf8");
  const revision = "if record.revision != expected {";
  const purge = "storage::sqlite::apps::tests::records::stale_purge_cannot_remove_a_later_deletion";
  const check = "record revision check";
  assert.equal(source.split(revision).length, 2, "Update mutation target for " + check);
  exercise(purge, check, undefined, ["--lib"]);
  writeFileSync(records, source.replace(revision, "if false {"));
  exercise(purge, check, "stale purge removed a newer record", ["--lib"]);
  writeFileSync(records, source);

  const query = join(copy.path, "apps/server/src/mcp/apps/query.rs");
  const lookup = readFileSync(query, "utf8");
  const active = "if record.trashed {";
  const deleted = "mcp::apps::tests::deleted_records_are_unavailable_even_to_views_with_delete";
  const visibility = "active app record check";
  assert.equal(lookup.split(active).length, 2, "Update mutation target for " + visibility);
  exercise(deleted, visibility, undefined, ["--lib"]);
  writeFileSync(query, lookup.replace(active, "if false {"));
  exercise(deleted, visibility, "app lookup exposed a deleted record", ["--lib"]);
  writeFileSync(query, lookup);

  const writes = join(copy.path, "apps/server/src/storage/sqlite/apps/writes.rs");
  const rules = readFileSync(writes, "utf8");
  const ask = "Rule::Ask => Ok(true),";
  const batch = "mcp::apps::tests::writes::mandatory_review_holds_the_whole_batch";
  const review = "mandatory app review";
  assert.equal(rules.split(ask).length, 2, "Update mutation target for " + review);
  exercise(batch, review, undefined, ["--lib"]);
  writeFileSync(writes, rules.replace(ask, "Rule::Ask => Ok(false),"));
  exercise(batch, review, "unapproved batch changed records", ["--lib"]);
  writeFileSync(writes, rules);

  const scope = 'return Err("Change outside the selection".into());';
  const scopeTest = "mcp::apps::tests::writes::full_auto_cannot_expand_a_selection";
  const scopeLabel = "app selection boundary";
  assert.equal(rules.split(scope).length, 2, "Update mutation target for " + scopeLabel);
  exercise(scopeTest, scopeLabel, undefined, ["--lib"]);
  writeFileSync(writes, rules.replace(scope, ""));
  exercise(scopeTest, scopeLabel, "selection allowed an unrelated creation", ["--lib"]);
  writeFileSync(writes, rules);

  const draftReview = "let review = before.needs_review(&definition);";
  const builderTest =
    "mcp::apps::tests::builder::consequential_changes_hold_the_draft_and_its_history";
  const builderLabel = "builder draft review";
  assert.equal(rules.split(draftReview).length, 2, "Update mutation target for " + builderLabel);
  exercise(builderTest, builderLabel, undefined, ["--lib"]);
  writeFileSync(writes, rules.replace(draftReview, "let review = false;"));
  exercise(builderTest, builderLabel, "unapproved draft replaced prior work", ["--lib"]);
  writeFileSync(writes, rules);

  const backup = join(copy.path, "apps/server/src/storage/sqlite/backup/apps.rs");
  const importer = readFileSync(backup, "utf8");
  const links = "if seen.insert((kind, target)) {";
  const restore = "storage::sqlite::backup::tests::app_data::restored_links_protect_their_targets";
  const rebuild = "restored app references";
  assert.equal(importer.split(links).length, 2, "Update mutation target for " + rebuild);
  exercise(restore, rebuild, undefined, ["--lib"]);
  writeFileSync(backup, importer.replace(links, "if !seen.insert((kind, target)) {"));
  exercise(restore, rebuild, "lost the restored reference", ["--lib"]);
  writeFileSync(backup, importer);
}
if (selected("agent-tools")) {
  const path = join(copy.path, "apps/server/src/runtime/agents/agent_tools.rs");
  const original = readFileSync(path, "utf8");
  const guard = "if !source.chat.configured {";
  const test =
    "runtime::agents::agent_tools::tests::writes_wait_until_the_session_reports_its_mode";
  const label = "workspace startup permission check";
  assert.equal(original.split(guard).length, 2, "Update mutation target for " + label);
  exercise(test, label, undefined, ["--lib"]);
  writeFileSync(path, original.replace(guard, "if false {"));
  exercise(test, label, "refuse writes before the first settings report", ["--lib"]);
  writeFileSync(path, original);

  const report = "Self::check_write_mode(t)?;";
  const reportTest =
    "runtime::agents::agent_tools::tests::delegated_reports_wait_for_the_new_connection_mode";
  const reportLabel = "delegated task reporting permission check";
  assert.equal(original.split(report).length, 2, "Update mutation target for " + reportLabel);
  exercise(reportTest, reportLabel, undefined, ["--lib"]);
  writeFileSync(path, original.replace(report, ""));
  exercise(reportTest, reportLabel, "refuse delegated reports before settings", ["--lib"]);
  writeFileSync(path, original);
}
if (selected("status")) {
  const path = join(copy.path, "apps/server/src/agent/work.rs");
  const original = readFileSync(path, "utf8");
  const test = "preview_items_stream_and_cancel_independently";
  exercise(test, "Tool status");
  assert.equal(original.split('"pending"').length, 2);
  writeFileSync(path, original.replace('"pending"', '"in_progress"'));
  exercise(test, "pending status", "tool status after patch");
  writeFileSync(path, original);
}
if (selected("providers")) exercise(providers, "Provider");
if (selected("sessions")) exercise(sessions, "Session");
for (const [version, file] of [
  ["v1", "management.rs"],
  ["v2", "preview/management.rs"],
] as const) {
  if (!requested.includes("providers") && !requested.includes("sessions")) break;
  const path = join(copy.path, "apps/server/src/agent", file);
  const original = readFileSync(path, "utf8");
  function omit(pattern: RegExp, test: string, method: string, failure: string) {
    if (!requested.includes(test === providers ? "providers" : "sessions")) return;
    const label = version + " " + method;
    assert.equal(original.match(pattern)?.length, 1, "Update mutation target for " + label);
    writeFileSync(path, original.replace(pattern, ""));
    exercise(test, label, failure);
  }
  for (const [operation, pattern] of [
    ["set", /cx\.request\(request\)\s*\.await\s*\.map_err\(provider_change_failed\)\?;/g],
    [
      "disable",
      /cx\.request\(\w+::DisableProviderRequest::new\([^\n;]+?\)\)\s*\.await\s*\.map_err\(provider_change_failed\)\?;/g,
    ],
  ] as const) {
    omit(pattern, providers, "providers/" + operation, "https://example.org/v1");
  }
  for (const request of ["Archive", "Unarchive", "Delete"]) {
    const operation = request.toLowerCase();
    const pattern = new RegExp(
      String.raw`cx\.request\(\w+::${request}SessionRequest::new\(\w+\.clone\(\)\)\)\s*\.await\s*\.map_err\(session_change_failed\)\?;`,
      "g",
    );
    omit(
      pattern,
      sessions,
      "session/" + operation,
      "session list after " + version + " " + operation,
    );
  }
  writeFileSync(path, original);
}

// Compile the pristine server once per worker. Every baseline still runs
// its own test against that binary, even after Cargo has built a mutant.
const executable = process.platform === "win32" ? "tuki-server.exe" : "tuki-server";
const binary = join(target, "debug", executable);
const pristine = join(copy.path, executable);
const run = promisify(execFile);
function buildServer() {
  return run("cargo", ["build", "--locked", "-p", "tuki-server"], {
    cwd: copy.path,
    env: mutationEnvironment(target),
  });
}

interface ClientMutation {
  file: string;
  from: string | RegExp;
  to: string;
  suite: string;
  spec?:
    | typeof promptRecovery
    | typeof promptRewind
    | typeof capacity
    | typeof schedules
    | typeof manualDrafts
    | typeof threadActions
    | typeof workflowActions;
  pattern: string;
  messages: string[];
}

// Register synchronously so a new case cannot accidentally start an
// unawaited build against the same source copy and Cargo target.
const clientMutations: ClientMutation[] = [];
function exerciseClientMutation(mutation: ClientMutation) {
  if (selected(mutation.suite)) clientMutations.push(mutation);
}

async function runClientMutation({
  file,
  from,
  to,
  suite,
  spec,
  pattern,
  messages,
}: ClientMutation) {
  const path = join(copy.path, "apps/server/src", file);
  const original = readFileSync(path, "utf8");
  assert.equal(original.split(from).length, 2, "Update mutation target for " + file);
  writeFileSync(path, original.replace(from, to));
  await verifyClientMutation(buildServer, (baseline) => {
    const env = {
      ...mutationEnvironment(target),
      TUKI_SERVER_BIN: baseline ? pristine : binary,
    };
    const result = spawnSync(
      process.execPath,
      [
        "--test",
        "--test-reporter=tap",
        "--test-name-pattern=" + pattern,
        spec ?? integrationSuites[suite]!,
      ],
      { env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
    );
    if (result.error) throw result.error;
    const lines = result.stdout.split(/\r?\n/);
    if (
      result.status !== (baseline ? 0 : 1) ||
      !lines.includes("# tests " + messages.length) ||
      !lines.includes("# pass " + (baseline ? messages.length : 0)) ||
      !lines.includes("# fail " + (baseline ? 0 : messages.length)) ||
      (!baseline &&
        (lines.filter((line) => line.includes("ERR_ASSERTION")).length !== messages.length ||
          messages.some((message) => !result.stdout.includes(message))))
    ) {
      console.error(result.stdout, result.stderr);
      throw new Error(file + " did not produce the expected client assertions");
    }
    console.log((baseline ? "Baseline passed for " : "Detected omitted operation in ") + file);
  });
  writeFileSync(path, original);
}

exerciseClientMutation({
  file: "runtime/boards.rs",
  from: "if thread.board_binding.upgrade().is_some() {",
  to: "if false {",
  suite: "boards",
  pattern: "^two viewers joining one thread leave exactly one request across both owners$",
  messages: ["The losing join must not reach the other owner"],
});

exerciseClientMutation({
  file: "runtime/boards.rs",
  from: "return Err(EDIT.into());\n                }\n                if drawing(revision) != drawing(&self.version) {",
  to: "return Err(EDIT.into());\n                }\n                if *revision != self.version {",
  suite: "boards",
  pattern: "^permission changes never refuse a drawing that is still open$",
  messages: ["A permission change must not refuse an open drawing"],
});

exerciseClientMutation({
  file: "runtime/boards.rs",
  from: "ended != Some(g.link.as_str())",
  to: "(ended.is_some() || g.link.is_empty())",
  suite: "boards",
  pattern: "^ending a link removes its board access and requests$",
  messages: ["Ending a link must remove its access and keep another computer's request"],
});

exerciseClientMutation({
  file: "runtime/agents/agent_tools/board.rs",
  from: '"containerId":ids[i]',
  to: '"containerId":null',
  suite: "agent-tools",
  pattern: "^agent diagram commits once",
  messages: ["Bind the label to the created box"],
});

exerciseClientMutation({
  file: "runtime/boards.rs",
  from: "Action::Read { .. } if permission != Access::Off => ()",
  to: "Action::Read { .. } => ()",
  suite: "agent-tools",
  pattern:
    "^whiteboard access belongs to this thread and stale agent edits cannot change another shape$",
  messages: ["Board read requires opt-in"],
});

exerciseClientMutation({
  file: "runtime/workspace/git.rs",
  from: "&& incomplete_status(&summary)",
  to: "&& false",
  suite: "worktrees",
  pattern: "^an incomplete Git scan cannot authorize checkout removal$",
  messages: ["Never report an incomplete scan as clean"],
});

exerciseClientMutation({
  file: "runtime/projects/worktrees.rs",
  from: 'Some("A thread still uses this checkout. Check archived threads too.")',
  to: 'Some("Checkout in use.")',
  suite: "worktrees",
  pattern: "^checkout removal explains the live blocker before any removal request$",
  messages: ["Identify the linked thread before removal"],
});

exerciseClientMutation({
  file: "runtime/projects/worktrees.rs",
  from: ".find(|row| row.target.path == path)",
  to: ".find(|_| false)",
  suite: "worktrees",
  pattern: "^Git refusal keeps a registered checkout available for retry$",
  messages: ["Keep a registered worktree after Git refuses removal"],
});

if (process.platform === "win32")
  exerciseClientMutation({
    file: "runtime/projects/worktrees.rs",
    from: "let mut pending = vec![root];",
    to: "let mut pending = Vec::<PathBuf>::new();",
    suite: "worktrees",
    pattern: "^a locked file keeps a managed checkout intact and removable after restart$",
    messages: ["A locked file must keep the Git registration"],
  });

exerciseClientMutation({
  file: "agent/steering.rs",
  from: 'if result.outcome == "injected"',
  to: 'if result.outcome == "injected" || result.outcome == "promptRequired"',
  suite: "steering",
  pattern: "^ACP v1 steering targets one live turn",
  messages: ["Idle refusal must never acknowledge a direction"],
});

exerciseClientMutation({
  file: "runtime/conversations/quota.rs",
  from: '"scheduled": false',
  to: '"scheduled": true',
  suite: "prompt",
  spec: promptRecovery,
  pattern: "^quota rejection waits for consent and resumes once after restart$",
  messages: ["Wait for consent before scheduling quota recovery"],
});

exerciseClientMutation({
  file: "session/commands.rs",
  from: 'let uri = named_uri.unwrap_or_else(|| format!("tuki://attachment/{index}"));',
  to: 'let uri = format!("tuki://attachment/{index}");',
  suite: "prompt",
  pattern: "^named resources keep their encoded filename and the agent reports a patch$",
  messages: ["Keep the encoded attachment filename"],
});

exerciseClientMutation({
  file: "runtime/conversations/transcript.rs",
  from: "&& !side_prompt",
  to: "&& { let _ = side_prompt; true }",
  suite: "prompt",
  pattern: "^a side chat keeps the typed question when the agent echoes the background$",
  messages: ["Keep the side question separate from background"],
});

exerciseClientMutation({
  file: "runtime/conversations/profile.rs",
  from: "t.pause(at);",
  to: "",
  suite: "prompt",
  pattern: "^ACP v1 profiles one partially updated tool across an approval$",
  messages: ["split execution at approval"],
});

exerciseClientMutation({
  file: "storage/sqlite/profile.rs",
  from: "for (seq, span) in (from..).zip(spans) {",
  to: "for (seq, span) in (from..).zip(spans).take(0) {",
  suite: "prompt",
  pattern: "^ACP v1 profiles one partially updated tool across an approval$",
  messages: ["read stored activity spans"],
});

exerciseClientMutation({
  file: "agent/preview.rs",
  from: "s.record(Receipt::Cancelled).await?;",
  to: "s.record(Receipt::Rejected).await?;",
  suite: "prompt",
  pattern: "^stopping before the receipt keeps transmitted work without a retry$",
  messages: ["keep stopped work recorded with the profiler hidden"],
});

exerciseClientMutation({
  file: "runtime/viewers/thread_commands.rs",
  from: "if expected_provider != t.meta.provider {",
  to: "if false {",
  suite: "phones",
  pattern: "^a delayed phone reply cannot reach a different first-turn provider$",
  messages: ["a stale phone reply must not reach the replacement provider"],
});

exerciseClientMutation({
  file: "runtime/viewers/thread_commands.rs",
  from: "t.receive_files(self, vec![], Some(text), None).await?;",
  to: "",
  suite: "phones",
  pattern: "^a phone sends beside the shared draft",
  messages: ["the message sent from the phone reaches the agent"],
});

exerciseClientMutation({
  file: "runtime/viewers/phones/devices.rs",
  from: 'PhoneAction::Revoke { id } => reply["revoked"] = json!(d.revoke(&id)?),',
  to: "PhoneAction::Revoke { .. } => (),",
  suite: "phones",
  pattern: "^revocation disconnects only the selected phone and persists after restart$",
  messages: ["Revocation removes only the selected phone"],
});

exerciseClientMutation({
  file: "runtime/viewers/phones.rs",
  from: "GitAction::Stage { .. } | GitAction::Unstage { .. }",
  to: "GitAction::StageAll { .. } | GitAction::Stage { .. } | GitAction::Unstage { .. }",
  suite: "phones-workspace",
  pattern: "^workspace edits require the reviewed text and Git acts on the selected project$",
  messages: ["Keep bulk staging local"],
});

exerciseClientMutation({
  file: "runtime/viewers/phones.rs",
  from: /terminal\s*&& matches!\(\s*command,/,
  to: "matches!(command,",
  suite: "phones-workspace",
  pattern: "^only the owner can issue a workspace grant and the terminal is a separate opt-in$",
  messages: ["Terminal access requires a separate grant"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/execution.rs",
  from: "run.os.as_ref().is_none_or(|os| os == &info.os)",
  to: "true",
  suite: "hosts",
  pattern: "^remote execution pins a Git commit and runs once on an eligible controlled host$",
  messages: ["An incompatible OS must block remote execution"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/dispatch.rs",
  from: '|| !parent.awaits_result(&format!("{}:{id}", link.saved.id))',
  to: "",
  suite: "hosts",
  pattern: "^remote execution pins a Git commit and runs once on an eligible controlled host$",
  messages: ["Reading a completed result must suppress its deferred wake"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/incoming.rs",
  from: "if headers.contains_key(header::ORIGIN) {",
  to: "if false {",
  suite: "hosts",
  pattern: "^a link carries one request and never a command$",
  messages: ["A web page cannot use this address"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/incoming.rs",
  from: 'return close(ws, 4400, "This connection only lists threads").await;',
  to: "continue;",
  suite: "hosts",
  pattern: "^a link carries one request and never a command$",
  messages: ["A command must end the connection"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/outgoing.rs",
  from: "if hello.id != issuer {",
  to: "if false && hello.id != issuer {",
  suite: "hosts",
  pattern: "^a host never offers its secret to another host at the same address$",
  messages: ["A replacement host must receive no invitation code"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/outgoing.rs",
  from: /if hello\.id != link\.id \{(?=\s*return Err\(HostStatus::Replaced\);\s*\}\s*let secret = link\.secret\.clone\(\);\s*let reply)/,
  to: "if false {",
  suite: "hosts",
  pattern: "^a host never offers its secret to another host at the same address$",
  messages: ["A replacement host must receive no secret"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/incoming.rs",
  from: "if !grant.control {",
  to: "if false {",
  suite: "hosts",
  pattern: "^a link carries one request and never a command$",
  messages: ["A list grant must never open a control session"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/relay.rs",
  from: "if role.phone().map(|grant| grant.access().id) != target.pairing {",
  to: "if role.phone().is_some() != target.pairing.is_some() {",
  suite: "hosts",
  pattern: "^control stays on the selected host and never exceeds the viewer grant$",
  messages: ["A replacement pairing cannot resume a linked viewer"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/relay.rs",
  from: "device.as_ref().is_none_or(phones::Grant::workspace)",
  to: "true",
  suite: "hosts",
  pattern: "^control stays on the selected host and never exceeds the viewer grant$",
  messages: ["A phone cannot gain workspace access"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/registry.rs",
  from: "if let Some(sessions) = self.sessions.remove(id) {",
  to: "if false && let Some(sessions) = self.sessions.remove(id) {",
  suite: "hosts",
  pattern: "^either side ends a link at once and neighbors keep working$",
  messages: ["Revocation must close the live connection"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts/outgoing.rs",
  from: "host.list = List::named(host.list.name.clone());",
  to: "",
  suite: "hosts",
  pattern: "^a host never offers its secret to another host at the same address$",
  messages: ["Reconnect must replace the old list"],
});

exerciseClientMutation({
  file: "runtime/viewers/hosts.rs",
  from: '.is_none_or(|value| value != "1")',
  to: '.is_some_and(|value| value == *"")',
  suite: "hosts",
  pattern: "^linked hosts stay off unless the server starts with the switch$",
  messages: ["Links stay hidden without the switch"],
});

exerciseClientMutation({
  file: "runtime/workspace/document.rs",
  from: "fs::rename(&temp, &target)?;",
  to: "fs::remove_file(&temp)?;",
  suite: "phones-workspace",
  pattern: "^workspace edits require the reviewed text and Git acts on the selected project$",
  messages: ["Publish the reviewed document to the selected project"],
});

exerciseClientMutation({
  file: "runtime/workspace/repository.rs",
  from: "if !state.markers.is_empty()",
  to: "if false",
  suite: "merge",
  pattern: "^complete merge checks the reviewed index",
  messages: ["Reject staged conflict markers without explicit review"],
});

exerciseClientMutation({
  file: "runtime/workspace/checkpoints.rs",
  from: "if preview != edit.preview {",
  to: "if preview.is_empty() {",
  suite: "checkpoints",
  pattern: "^a checkpoint restores only the selected tracked edit",
  messages: ["Reject an unrelated preview before replacing the file"],
});

exerciseClientMutation({
  file: "runtime/workspace/terminal.rs",
  from: "socket.and_then(|socket| socket.bind(addr))",
  to: "socket.map(drop)",
  suite: "project-actions",
  pattern: "^a preview never opens an occupied port",
  messages: ["Never open an existing listener"],
});

exerciseClientMutation({
  file: "runtime/projects/project_actions/verification.rs",
  from: "|| state != self.record.checkout",
  to: "",
  suite: "project-actions",
  pattern: "^linked pull results use the trusted action",
  messages: ["a successful process cannot hide a checkout edit"],
});

exerciseClientMutation({
  file: "runtime/workspace/github/draft.rs",
  from: '"githubLinks": [link]',
  to: '"githubLinks": []',
  suite: "github",
  pattern: "^issue drafts keep one linked unsent thread",
  messages: ["Reuse the linked issue across viewers"],
});

exerciseClientMutation({
  file: "runtime/workspace/github/trends.rs",
  from: "if old.attempt > run.attempt {",
  to: "if old.attempt == run.attempt {",
  suite: "github",
  pattern: "^trends count only decisive latest attempts",
  messages: ["count the latest attempt across pages and exclude blocked jobs"],
});

exerciseClientMutation({
  file: "runtime/workspace/github/write.rs",
  from: 'if verify_head(repo, Pull, &id, &head).await?.state != "open" {',
  to: 'let _ = head; if current(repo, Pull, &id).await?.state != "open" {',
  suite: "github",
  pattern: "^a review reply stays on its root and rejects stale, malformed or foreign targets$",
  messages: ["Reject a reply after the pull head changes"],
});

exerciseClientMutation({
  file: "runtime/projects/resources.rs",
  from: "target, Some(item.clone()), old",
  to: "target, None, old",
  suite: "agent-tools",
  pattern: "^agents curate project resources",
  messages: ["Saving a resource must publish the exact reference to another viewer"],
});

exerciseClientMutation({
  file: "runtime/agents/agent_tools/threads/message.rs",
  from: 'AgentMessages::Off => return Err("Agent messages are off on this host.".into()),',
  to: "AgentMessages::Off => {},",
  suite: "agent-tools",
  pattern: "^agent messages need one live review",
  messages: ["Off must refuse a follow-up before it starts a turn"],
});

exerciseClientMutation({
  file: "runtime/agents/agent_tools/threads.rs",
  from: "action == Organization::Pin)",
  to: "false)",
  suite: "agent-tools",
  pattern: "^organization tools enforce",
  messages: ["Agent pin must persist the requested state"],
});

exerciseClientMutation({
  file: "runtime/projects/removal.rs",
  from: "self.hide_project(root.to_owned(), &self.project_roots(id));",
  to: "let _ = id;",
  suite: "projects",
  pattern: "^removing a project keeps",
  messages: ["Keep removed project hidden across restart"],
});

exerciseClientMutation({
  file: "runtime/projects/removal.rs",
  from: "t.has_pending_results()",
  to: "false",
  suite: "delegation",
  pattern: "^a child wake waits through model rejection",
  messages: ["Keep the project open for a pending delegated result"],
});

exerciseClientMutation({
  file: "runtime/preferences.rs",
  from: "enabled: workspace,",
  to: "enabled: false,",
  suite: "agent-tools",
  pattern: "^new chats use viewer defaults once",
  messages: ["New chats must apply the workspace tools default on discovery"],
});

exerciseClientMutation({
  file: "runtime/preferences.rs",
  from: "let theme_changed = migrate_theme(&mut saved);",
  to: "let theme_changed = false;",
  suite: "agent-tools",
  pattern: "^the saved default theme migrates",
  messages: ["Upgrade the saved default theme on restart"],
});

exerciseClientMutation({
  file: "agent.rs",
  from: "launch.project_instructions.take()",
  to: "launch.project_instructions.take().filter(|_| false)",
  suite: "project-context",
  pattern: "^v[12] sends project rules",
  messages: [
    "v1 wire prompt must include project rules",
    "v2 wire prompt must include project rules",
  ],
});

exerciseClientMutation({
  file: "runtime/conversations/lifecycle.rs",
  from: "launch.context_guide = guide;",
  to: "launch.context_guide = guide.filter(|_| false);",
  suite: "context-unifier",
  pattern: "^v[12] delivers scoped library",
  messages: ["v1 must receive library guidance", "v2 must receive library guidance"],
});

exerciseClientMutation({
  file: "runtime/agents/accounts.rs",
  from: "if preview_profile(&agent).is_some() && !preview {",
  to: "if preview_profile(&agent).is_some() && !preview && false {",
  suite: "accounts",
  pattern: "^kiro requires opt-in",
  messages: ["A preview account requires explicit consent"],
});

exerciseClientMutation({
  file: "runtime/agents/accounts.rs",
  from: "for (variable, suffix) in profile_paths(agent) {",
  to: "for (variable, suffix) in profile_paths(agent).take(0) {",
  suite: "accounts",
  pattern: "^work in progress blocks removal",
  messages: ["An added account must run in its own folder"],
});

exerciseClientMutation({
  file: "runtime/agents/accounts.rs",
  from: '"data/opencode/opencode.db"',
  to: '"data/opencode/other.db"',
  suite: "accounts",
  pattern: "^opencode requires opt-in",
  messages: ["The login terminal must use the selected profile paths"],
});

exerciseClientMutation({
  file: "runtime/agents/accounts.rs",
  from: "if delete_folder && let Some(folder) = account.folder {",
  to: "if let Some(folder) = account.folder {",
  suite: "accounts",
  pattern: "^work in progress blocks removal",
  messages: ["Tuki deletes a folder only when asked"],
});

exerciseClientMutation({
  file: "storage/sqlite.rs",
  from: "UPDATE project_folders SET data=? WHERE root=?",
  to: "UPDATE project_folders SET data=coalesce(data, ?) WHERE root=?",
  suite: "projects",
  pattern: "^scratch promotion preserves",
  messages: ["Promoted project identity persisted"],
});

exerciseClientMutation({
  file: "runtime/preferences.rs",
  from: 'apply_override(&mut prefs, "projectIcons", root, icon);',
  to: 'apply_override(&mut prefs, "projectIcons", root, icon.or(Some(None)));',
  suite: "projects",
  pattern: "^project display edits preserve",
  messages: ["Clearing a project title preserves its icon"],
});

exerciseClientMutation({
  file: "runtime/conversations/mod.rs",
  from: /self\.meta\.fields\["running"\] = json!\(false\);(?=\s+self\.chat\.status = ThreadStatus::Stopping;)/,
  to: "",
  suite: "prompt",
  pattern: "^a stop remains cancelled across a crash before the adapter replies$",
  messages: ["cancelled work must not be resumable"],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/dispatch.rs",
  from: "prompt: self.outgoing_prompt(queued.prompt.clone(), position),",
  to: 'prompt: Prompt { text: "stale draft".into(), ..queued.prompt.clone() },',
  suite: "prompt",
  spec: promptRecovery,
  pattern: "^submissions during an ordinary acknowledgement wait run in order$",
  messages: ["The adapter must receive the submitted prompts in order"],
});

exerciseClientMutation({
  file: "runtime/viewers/thread_commands.rs",
  from: /\bgeneration != t\.meta\.draft_generation(?=\s+\|\|)/,
  to: "false",
  suite: "queue",
  pattern: "^one draft generation survives concurrent sends and identical retyping$",
  messages: ["Reject a consumed generation even when the text matches"],
});

exerciseClientMutation({
  file: "runtime/viewers/thread_commands.rs",
  from: "if empty_draft == Some(true)",
  to: "if false",
  suite: "phrases",
  pattern: "^a phrase never replaces a draft another viewer started$",
  messages: ["Phrases must not discard a draft"],
});

exerciseClientMutation({
  file: "runtime/viewers/phones.rs",
  from: "if self.host.is_some() && matches!(command, Cmd::Preferences { .. }) {",
  to: "if false {",
  suite: "hosts",
  pattern: "^a phone may arrange Home directly but never through a control link$",
  messages: ["A linked viewer must not arrange Home"],
});

exerciseClientMutation({
  file: "runtime/viewers/phones.rs",
  from: "Cmd::Preferences { changes } => arranges_home(changes),",
  to: "Cmd::Preferences { changes } => changes.home_layout.is_some(),",
  suite: "home",
  pattern: "^a phone arranges Home without gaining another setting",
  messages: ["A layout must not carry another setting"],
});

exerciseClientMutation({
  file: "runtime/viewers/commands.rs",
  from: /return Ok\(json!\(v\.selected\)\);(?=\s+}\s+Cmd::ContinueThread)/,
  to: "return Ok(Value::Null);",
  suite: "home",
  pattern: "^a prompt from Home opens as a draft",
  messages: ["The reply identifies this draft"],
});

exerciseClientMutation({
  file: "runtime/preferences.rs",
  from: "check_home(layout)?;",
  to: "",
  suite: "home",
  pattern: "^viewers share one arrangement",
  messages: ["A repeated section must be refused"],
});

exerciseClientMutation({
  file: "runtime/preferences.rs",
  from: "flows.push(paused);",
  to: "flows.push(flow.clone());",
  suite: "workflows",
  pattern: "^Workflows stays available for a pending decision",
  messages: ["Turning off Workflows must pause its triggers"],
});

exerciseClientMutation({
  file: "runtime/automation/workflows/hooks.rs",
  from: "flow.pending_deliveries.len() >= 100",
  to: "flow.pending_deliveries.len() > 100",
  suite: "workflows",
  pattern: "^signed deliveries stop at 100 pending events",
  messages: ["The full webhook queue must refuse new IDs"],
});

exerciseClientMutation({
  file: "runtime/automation/workflows/run.rs",
  from: 'tracing::warn!(%error, "Could not save stopped workflow task");',
  to: "break;",
  suite: "workflows",
  pattern: "^cancellation still stops both agents if saving the first child fails$",
  messages: ["Immediate stop writes for both children"],
});

exerciseClientMutation({
  file: "runtime/conversations/mod.rs",
  from: 'self.composer.is_none() || !next.fields["setup"].is_null()',
  to: "true",
  suite: "projects",
  pattern: "^choosing a provider keeps a blank composer private",
  messages: ["Provider selection must stay private"],
});

exerciseClientMutation({
  file: "runtime/viewers/thread_commands.rs",
  from: "imported.pending_folder = d.thread(&id)?.pending_folder.clone();",
  to: "imported.pending_folder = None;",
  suite: "session-actions",
  pattern: "^ACP v[12] keeps the No Project folder on import",
  messages: ["v1 must retain the session folder", "v2 must retain the session folder"],
});

exerciseClientMutation({
  file: "runtime/mod.rs",
  from: /t\.composer = Some\(Composer::Closing\);\s*return;/,
  to: "",
  suite: "session-actions",
  pattern: "^ACP v[12] leaving a blank chat preserves an in-flight session deletion",
  messages: ["v1 must wait for the deletion receipt", "v2 must wait for the deletion receipt"],
});

exerciseClientMutation({
  file: "runtime/conversations/events.rs",
  from: "self.entries.retain(|e| !remove(e));",
  to: "",
  suite: "prompt",
  spec: promptRewind,
  pattern: "^ACP v2 rewind across viewers and restart, fault=none$",
  messages: ["rewind publishes only committed history"],
});

exerciseClientMutation({
  file: "runtime/conversations/mod.rs",
  from: "if std::mem::take(&mut self.chat.dispatch_after_save) {",
  to: "if false {",
  suite: "prompt",
  spec: promptRewind,
  pattern: "^ACP v2 automatically applies a queued model after rewind$",
  messages: ["Resume model selection on the rewind receipt"],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/submit.rs",
  from: "(None, None) => None,",
  to: "(None, _) => None,",
  suite: "prompt",
  pattern: "^v[12] rejects a stale suggested draft",
  messages: [
    "v1 must reject a stale suggestion before sending",
    "v2 must reject a stale suggestion before sending",
  ],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/submit.rs",
  from: "draft.provider != self.meta.provider || draft.handoff != self.handoff_position()",
  to: "false",
  suite: "prompt",
  pattern: "^v[12] requires an edit before sending a suggestion across a handoff",
  messages: [
    "Missing expected rejection: v1 must not replay a previous agent's suggestion",
    "Missing expected rejection: v2 must not replay a previous agent's suggestion",
  ],
});

exerciseClientMutation({
  file: "suggestions.rs",
  from: "    Ok(blocks)",
  to: "    blocks.reverse(); Ok(blocks)",
  suite: "prompt",
  pattern: "^v[12] preserves an unedited suggestion",
  messages: ["v1 sends the original suggestion blocks", "v2 sends the original suggestion blocks"],
});

exerciseClientMutation({
  file: "runtime/workspace/github/search.rs",
  from: "Ok(pulls)",
  to: "Ok(Vec::new())",
  suite: "github",
  pattern: "^title search returns only numbered open pulls from the current origin$",
  messages: ["Keep both matching pull numbers outside the recent page"],
});

exerciseClientMutation({
  file: "runtime/workspace/github/write.rs",
  from: "let (method, path, body, reply_to) = match self {",
  to: 'if matches!(&self, Self::Start { .. }) { return Ok(json!({"number":null})); } let (method, path, body, reply_to) = match self {',
  suite: "github",
  pattern: "^line discussions validate the selected patch and resolve only the chosen thread$",
  messages: ["Post the discussion on the selected changed line"],
});

exerciseClientMutation({
  file: "runtime/workspace/github/write.rs",
  from: "|| state.revision != revision",
  to: "",
  suite: "github",
  pattern: "^line discussions validate the selected patch and resolve only the chosen thread$",
  messages: ["Reject resolution after a reply edit"],
});

exerciseClientMutation({
  file: "runtime/workspace/github/write.rs",
  from: "Self::Resolve(node) => return reviews::resolve(&node).await,",
  to: 'Self::Resolve(_) => return Ok(json!({"number":null})),',
  suite: "github",
  pattern: "^line discussions validate the selected patch and resolve only the chosen thread$",
  messages: ["Resolve the selected discussion on GitHub"],
});

exerciseClientMutation({
  file: "runtime/conversations/task/graph.rs",
  from: "&& !child.owns_active_task(&run.id)",
  to: "&& true",
  suite: "delegation",
  pattern: "^archive keeps a waiting delegation",
  messages: ["Show a waiting delegation after archiving its parent"],
});
exerciseClientMutation({
  file: "runtime/conversations/new_thread.rs",
  from: 't.meta.fields["manualTaskId"] == task.task_id',
  to: "false",
  suite: "delegation",
  spec: manualDrafts,
  pattern: "^two viewers and a retry after restart",
  messages: ["Both viewers must receive the same conversation"],
});
exerciseClientMutation({
  file: "runtime/conversations/history.rs",
  from: "self.descendants(id, false, active, false, &jobs)",
  to: "Vec::<String>::new()",
  suite: "delegation",
  spec: threadActions,
  pattern: "^finished descendants follow",
  messages: ["Settle the finished child with its parent"],
});
exerciseClientMutation({
  file: "runtime/conversations/history.rs",
  from: "impact.unfinished > 0",
  to: "false",
  suite: "delegation",
  pattern: "^archive preserves unfinished",
  messages: ["Refuse to delete unfinished tasks"],
});
exerciseClientMutation({
  file: "runtime/conversations/task/graph.rs",
  from: "digest.update(serde_json::to_vec(&self.threads[selected].active_task)?);",
  to: "digest.update([]);",
  suite: "delegation",
  pattern: "^a follow-up cannot reuse a previous delegated run's empty task revision$",
  messages: ["reject the previous run's task revision"],
});
exerciseClientMutation({
  file: "runtime/conversations/work.rs",
  from: "&& item.source == Source::Agent",
  to: "&& item.source == Source::Plan",
  suite: "delegation",
  pattern: "^manual and reported work share the board but only their owners can report changes$",
  messages: ["a viewer cannot restart an agent's task"],
});
exerciseClientMutation({
  file: "runtime/conversations/work.rs",
  from: /Stage::Interrupted\s*} else \{\s*Stage::Review/,
  to: "Stage::Interrupted } else { Stage::Completed",
  suite: "delegation",
  pattern: "^manual and reported work share the board but only their owners can report changes$",
  messages: ["finishing a turn cannot complete an unfinished task"],
});
exerciseClientMutation({
  file: "runtime/conversations/task/graph.rs",
  from: "blockers.push(blocker_id);",
  to: "drop(blocker_id);",
  suite: "delegation",
  pattern: "^project blockers belong to runs and survive restart without launching work$",
  messages: ["the second viewer must see both saved blockers"],
});

exerciseClientMutation({
  file: "runtime/conversations/task.rs",
  from: "next_model: task.model.map(",
  to: "next_model: task.model.filter(|_| false).map(",
  suite: "delegation",
  pattern: "^v[12] child confirms its requested model before the first prompt",
  messages: [
    "v1 confirm the delegated model before dispatch",
    "v2 confirm the delegated model before dispatch",
  ],
});

exerciseClientMutation({
  file: "runtime/conversations/startup.rs",
  from: /&& self\.unsent_draft\(\)\s+&& self\.outbox\.queue\.is_empty\(\)/,
  to: "&& self.outbox.queue.is_empty()",
  suite: "delegation",
  pattern: "^a cold interrupted task cannot be continued",
  messages: ["Provider changes must leave interrupted tasks idle"],
});

exerciseClientMutation({
  file: "updates.rs",
  from: 'schema["properties"][name]["type"] == "integer" && !value.is_i64()',
  to: 'schema["properties"][name]["type"] == "integer" && !value.is_number()',
  suite: "delegation",
  pattern: "^form questions wake the owner",
  messages: ["Reject out-of-range form integers before consuming the question"],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/submit.rs",
  from: /self\.chat\s*\.next_model\s*\.clone\(\)\s*\.or_else\(\|\| self\.queued_selection\(\)\),/,
  to: "None,",
  suite: "session-options",
  pattern: "^v[12] binds next-message settings to the intended prompt, queued$",
  messages: [
    "v1 saves settings on the intended queued message",
    "v2 saves settings on the intended queued message",
  ],
});

exerciseClientMutation({
  file: "runtime/viewers/thread_commands.rs",
  from: "t.chat.approval_revision.as_ref() != Some(&revision)",
  to: "revision.is_empty()",
  suite: "session-options",
  pattern: "^v[12] full access requires a current review and expires on disconnect$",
  messages: [
    "v1 requires the current approval revision",
    "v2 requires the current approval revision",
  ],
});

exerciseClientMutation({
  file: "runtime/viewers/snapshots.rs",
  from: "view.builtin_providers = Some(d.configured.iter().map(|id| id.to_string()).collect());",
  to: "view.builtin_providers = None;",
  suite: "session-options",
  pattern: "^the picker gets configured",
  messages: ["Missing configured picker providers"],
});

exerciseClientMutation({
  file: "session.rs",
  from: "options.push(mode.clone());",
  to: "let _ = mode;",
  suite: "session-options",
  pattern: "^v1 legacy mode waits",
  messages: ["Legacy approvals survive a settings refresh"],
});

exerciseClientMutation({
  file: "agent/setup.rs",
  from: "error.code == ErrorCode::INTERNAL_ERROR",
  to: "false",
  suite: "session-options",
  pattern: "^v[12] preloads a shared advisory list",
  messages: [
    "v1 must preserve the session after a model rejection",
    "v2 must preserve the session after a model rejection",
  ],
});

exerciseClientMutation({
  file: "agent/setup.rs",
  from: ".is_some_and(|expected| mode.is_none_or(|o| &o.value != expected))",
  to: ".is_some_and(|_| false)",
  suite: "session-options",
  pattern: "^v[12] stops on a (mismatched|missing) mode confirmation$",
  messages: [
    "v1 mismatched mode must stop the agent",
    "v1 missing mode must stop the agent",
    "v2 mismatched mode must stop the agent",
    "v2 missing mode must stop the agent",
  ],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/attachments.rs",
  from: /self\.outbox_mut\(\)\.queue\.pop_back\(\);(?=\s+return Err\(error\);\s+\}\s+return Ok)/,
  to: "",
  suite: "queue",
  pattern: "^a rejected attachment write cannot append a queued send or change a draft$",
  messages: ["Rejected copy must leave the original queue intact"],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/submit.rs",
  from: "self.meta.draft_generation = generation;",
  to: "",
  suite: "queue",
  pattern: "^a rejected attachment write cannot append a queued send or change a draft$",
  messages: ["A refused queued send must leave the draft generation available for retry"],
});

exerciseClientMutation({
  file: "runtime/conversations/suggestions.rs",
  from: "Some(row),",
  to: "None,",
  suite: "reply-suggestions",
  pattern: "^separate suggestion launches keep their source",
  messages: ["A saved suggestion must not launch twice after restart"],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/review.rs",
  from: "|| !self.outbox.images.iter().map(|item| &item.id).eq(ids)",
  to: "",
  suite: "diff-comments",
  pattern: "^element feedback saves one marked image",
  messages: ["Reject browser feedback when the attachment list changed"],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/review.rs",
  from: "self.outbox_mut().images.pop();",
  to: "",
  suite: "diff-comments",
  pattern: "^element feedback saves one marked image",
  messages: ["A refused save must remove the uncommitted screenshot"],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/review.rs",
  from: "find(|(key, _)| key == &id)",
  to: "find(|_| false)",
  suite: "diff-comments",
  pattern: "^plan comment receipts survive restart",
  messages: ["A saved comment must not be appended twice"],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/review.rs",
  from: "current.as_ref() == Some(&version)",
  to: "true || current.as_ref() == Some(&version)",
  suite: "diff-comments",
  pattern: "^plan comment receipts survive restart",
  messages: ["Do not save an unconfirmed quote from a missing plan"],
});

exerciseClientMutation({
  file: "runtime/viewers/connection.rs",
  from: "Ok(value) if publish_first =>",
  to: "Ok(value) if publish_first && false =>",
  suite: "diff-comments",
  pattern: "^plan comment receipts survive restart",
  messages: ["Deliver the saved draft before acknowledging plan feedback"],
});

exerciseClientMutation({
  file: "runtime/conversations/queue/submit.rs",
  from: ".map(|f| f.at)",
  to: ".map(|_| end)",
  suite: "queue",
  pattern:
    "^inline attachments keep their place across queue edits and reject stale or split offsets$",
  messages: ["Queued file must stay at the paste position"],
});

exerciseClientMutation({
  file: "agent/predict.rs",
  from: "Some(names) if names.is_empty() => {}",
  to: "Some(_) => {}",
  suite: "predictions",
  pattern: "^the conversation waits until every MCP server in the agent's settings is off$",
  messages: ["every configured server must be off before the conversation is sent"],
});

exerciseClientMutation({
  file: "runtime/conversations/predictions.rs",
  from: "viewed && thread.awaits_message()",
  to: "viewed || thread.awaits_message()",
  suite: "predictions",
  pattern: "^typing or leaving while the agent starts keeps the conversation back$",
  messages: ["a draft must stop the request"],
});

exerciseClientMutation({
  file: "runtime/mod.rs",
  from: "(automated || !d.agent_suggestions())",
  to: "(automated && !d.agent_suggestions())",
  suite: "predictions",
  pattern: "^a scheduled run gets no suggestion from either source$",
  messages: ["agent must not answer an automatic message"],
});

exerciseClientMutation({
  file: "runtime/conversations/lifecycle.rs",
  from: "Suggestions::AfterSchedule",
  to: "Suggestions::On",
  suite: "predictions",
  pattern: "^v[12] disables prediction at the agent for scheduled work$",
  messages: ["v1 scheduled prediction", "Claude must not predict a scheduled follow-up"],
});

exerciseClientMutation({
  file: "agent/preview.rs",
  from: "if active || waiting || !reopen.due(wanted) => {}",
  to: "if active || waiting || !reopen.due(wanted) || true => {}",
  suite: "predictions",
  pattern: "^a connected Claude stops and starts predicting without losing the thread's access$",
  messages: ["Claude must restart before it gets the next message"],
});

exerciseClientMutation({
  file: "runtime/conversations/lifecycle.rs",
  from: "is_some_and(|t| !t.background_work())",
  to: "is_some_and(|_| true)",
  suite: "predictions",
  pattern: "^a setting change never interrupts background work or an unsent thread$",
  messages: ["the work must keep running"],
});

exerciseClientMutation({
  file: "agent/preview/reopen.rs",
  from: '|| !["model", "mode"]',
  to: '|| false && !["model", "mode"]',
  suite: "predictions",
  pattern: "^a stuck restart sends nothing, and the next message reconnects$",
  messages: ["an unconfirmed session must not get the message"],
});

exerciseClientMutation({
  file: "runtime/viewers/thread_commands.rs",
  from: 'if t.meta.fields["archived"] == true && needs_agent(&action) {',
  to: "if false && needs_agent(&action) {",
  suite: "failures",
  pattern: "^an archived conversation keeps its draft and queue until it is restored$",
  messages: ["An archived conversation must not reach an agent"],
});

exerciseClientMutation({
  file: "runtime/conversations/failure.rs",
  from: "if !signed_in(state) {",
  to: "if true {",
  suite: "failures",
  pattern: "^signing in clears the warning and keeps the message paused \\(signin v1\\)$",
  messages: ["A confirmed account must clear the warning"],
});

exerciseClientMutation({
  file: "runtime/mod.rs",
  from: 'match patch["state"].as_str() {',
  to: 'match Some(patch["state"].as_str().unwrap_or("authenticated")) {',
  suite: "failures",
  pattern: "^a usage report cannot stand in for signing in \\(v1\\)$",
  messages: ["Only a confirmed account may clear the warning"],
});

exerciseClientMutation({
  file: "runtime/conversations/transcript.rs",
  from: "if !files && text.starts_with(&repeat.seen) {",
  to: "if false && !files && text.starts_with(&repeat.seen) {",
  suite: "failures",
  pattern: "^compacting never repeats an earlier answer$",
  messages: ["Compacting must not repeat an earlier answer"],
});

exerciseClientMutation({
  file: "runtime/automation/schedules.rs",
  from: "due.truncate(CONCURRENT.saturating_sub(self.working_automation()));",
  to: "let _ = (CONCURRENT, self.working_automation());",
  suite: "workflows",
  spec: schedules,
  pattern: "^missed tasks start four at a time",
  messages: ["Only four scheduled tasks may work at once"],
});

exerciseClientMutation({
  file: "runtime/automation/schedules.rs",
  from: '|| schedule && t.meta.fields["scheduleStatus"] == "running"',
  to: "|| schedule",
  suite: "workflows",
  spec: schedules,
  pattern: "^missed tasks start four at a time",
  messages: ["Follow-up messages must not delay scheduled tasks"],
});

exerciseClientMutation({
  file: "runtime/automation/workflows/run.rs",
  from: "if agents > 0 && !data.has_room(id, queued.unwrap_or(since), agents) {",
  to: "if false && !data.has_room(id, queued.unwrap_or(since), agents) {",
  suite: "workflows",
  spec: capacity,
  pattern: "^scheduled tasks and workflow agents share four places in due order$",
  messages: ["A step must wait until all its agents fit"],
});

exerciseClientMutation({
  file: "runtime/automation/workflows/run.rs",
  from: "if !between_steps(run) || run.source == MANUAL {",
  to: "if run.status != Running || run.source == MANUAL {",
  suite: "workflows",
  spec: capacity,
  pattern: "^a run joins the line only between steps$",
  messages: ["A working step must not join the line"],
});

exerciseClientMutation({
  file: "runtime/automation/workflows/run.rs",
  from: ".filter(|_| validate(&data, &f.root, &f.definition).is_ok())?",
  to: "?",
  suite: "workflows",
  spec: capacity,
  pattern: "^overdue work waits for a missing agent without blocking the line$",
  messages: ["Waiting for an agent must not fill the log"],
});

exerciseClientMutation({
  file: "runtime/automation/schedules.rs",
  from: "due.retain(|(at, _)| *at <= first);",
  to: "let _ = first;",
  suite: "workflows",
  spec: capacity,
  pattern: "^scheduled tasks and workflow agents share four places in due order$",
  messages: ["A later task must not pass a waiting step"],
});

exerciseClientMutation({
  file: "runtime/automation/schedules.rs",
  from: "|| workflow && t.running_workflow()",
  to: "|| false && workflow && t.running_workflow()",
  suite: "workflows",
  spec: capacity,
  pattern: "^scheduled tasks and workflow agents share four places in due order$",
  messages: ["Workflow agents must hold places too"],
});

exerciseClientMutation({
  file: "runtime/projects/project_actions.rs",
  from: "&& grant.scope == grant_scope(&files.scope, own, action)?",
  to: "&& grant_scope(&files.scope, own, action).is_ok()",
  suite: "workflows",
  spec: workflowActions,
  pattern: "^an unattended action survives a restart and a commit",
  messages: ["An unattended approval covers only the reviewed command"],
});

exerciseClientMutation({
  file: "runtime/projects/project_actions.rs",
  from: ".is_some_and(|(_, token)| !grants.contains(token))",
  to: ".is_some_and(|(_, token)| grants.first() != Some(token))",
  suite: "workflows",
  spec: workflowActions,
  pattern: "^a waiting run follows its approval when someone widens or ends it$",
  messages: ["Allowing more must not cancel a waiting run"],
});

exerciseClientMutation({
  file: "runtime/automation/workflows.rs",
  from: "flow.definition = definition;\n            flow.enabled = false;",
  to: "flow.definition = definition;",
  suite: "workflows",
  pattern: "^editing a workflow rejects stale viewers",
  messages: ["Editing must pause automatic triggers"],
});
exerciseClientMutation({
  file: "runtime/automation/workflows/run.rs",
  from: "model: agent.model.clone(),",
  to: "model: None,",
  suite: "workflows",
  pattern: "^editing a workflow rejects stale viewers",
  messages: ["The workflow agent must use the chosen model"],
});

if (clientMutations.length) {
  await buildServer();
  cpSync(binary, pristine);
  for (const mutation of clientMutations) await runClientMutation(mutation);
}

assert.deepEqual([...remaining], [], "Selected mutation suite has no cases");

---
name: tuki-quality
description: Choose, run and interpret Tuki's quality checks (verify, coverage, mutations, the CI planner) and extend them. Use before calling a Tuki change done, when a Quality job fails, when adding a mutation case or regression test, when changing Moon inputs or the planner, or when writing the Verification section of a PR.
---

# Tuki quality checks

Start with the [project rules](../../../AGENTS.md) and [coverage floors](../../../DEVELOPMENT.md#coverage-and-regression-checks). Choose a focused run below. For timing, security and recovery checks, see [regression checks by area](#regression-checks-by-area).

## 1. Choose the evidence before writing code

1. Name the observable effect and the state owner, as in [keep changes simple](../../../AGENTS.md#keep-changes-simple).
2. Find the row for the flow in the [regression cases](../../../AGENTS.md#regression-cases) table and extend that test file. Add a new file only when no row fits.
3. An acknowledgement alone can hide a missing write. Read the state back on a fresh read or from a second viewer, check an unchanged neighbour and cover the stale, denied and malformed paths. See [test the effect of an action](../../../AGENTS.md#test-the-effect-of-an-action).
4. Reproduce the bug first at the boundary where it is observable. For agent and shared state flows, use the scripted adapter through the real WebSocket. Keep the failing output locally. A test that passed before the fix proves nothing.

| Area | Typical check | Focused rerun |
| --- | --- | --- |
| Rust server and protocol | `apps/server/tests/*.rs` and tests in each crate | `moon run server:test --force` for the server, `moon run protocol:test --force` for the protocol and `moon run server:test-browser --force` for Chromium |
| Shared state, delivery, tools | `apps/server/tests/integration/<area>/` with two real viewers | `moon run server:integration-conversations --force`, or the task for that area |
| Scripted agents | Assert session setup before a prompt or approval reply in the [display adapter](../../../e2e/fixtures/display.ts). Check the [shared peer](../../../libs/testing/peers/agent.ts) in its own package too. | Run `moon run server:typecheck testing:typecheck e2e:typecheck --force` and the affected journey. |
| Phone pairing through the web host | `apps/web/tests/integration/` | `moon run web:integration --force` |
| Shared client logic | `*.test.ts` beside the module in `libs/client/src` | `moon run client:test --force` |
| Electron and browser workflows | `e2e/<area>/`, or `apps/desktop/tests/<area>/` for Electron only | `moon run e2e:run --force` |
| Controls | Stories with play assertions in `libs/client/src` | `moon run desktop:test-storybook --force` |
| Planner, sign-off, titles, nightly notes, boundaries, budgets | `.github/quality/*.test.ts` | `moon run root:test-quality --force` |
| READMEs, skills, Moon and workflows | `.github/quality/repository/*.test.ts` | `moon run root:test-repository --force` |

To run one Node test, use `node --test --test-name-pattern="<name>" <path>`. See [test ownership](../../../AGENTS.md#test-ownership) before adding or moving a file. Build in the worktree’s own `target/` and use a temporary profile in [its temporary folder](../../../DEVELOPMENT.md#clean-up-a-worktree). For managed projects, [check the temporary directory](../../../libs/testing/README.md#managed-projects) before starting the server. Never stop the user's running server.

## 2. Run the gates

Run the focused tests above and complete the [privacy review](../../../AGENTS.md#privacy-review) before pushing. GitHub Actions runs the full stages on the PR. [Before merging](../../../AGENTS.md#before-merging) lists the checks to require and the few reasons to run a full stage locally.

To reproduce CI locally, follow [run the checks](../../../DEVELOPMENT.md#run-the-checks) and [mutation builds](../../../DEVELOPMENT.md#mutation-builds). Record the selected suites or reason for a full run. Run affected sites separately. Verify the PR commits’ [sign-off](../../../CONTRIBUTING.md#sign-off) in CI. Local tests check only the logic.

- The [title check](../../../.github/quality/title.ts) has its own workflow. An `edited` trigger in Quality would cancel the full run on every description edit. Give any check of PR text its own workflow. Pass the text through `env` and never print it, because a runner acts on output lines that start with `::`. The runner still shows `env` values in the public log, so this does not keep them private.
- Run `moon run root:clean` when the PR has merged or you hand the work back. Keep the output between runs because a clean build costs far more. When changing [the command](../../../.github/quality/clean.ts), run its tests on Windows too. Windows moves a folder that holds a running program and refuses one with an open file, so a trial move alone misses a running server.
- Keep mutation source copies under the marked temporary folder. A killed Node test used to leave copies inside the package. Link the package dependencies into the copy and run the [cleanup tests](../../../.github/quality/clean.test.ts) to verify the location and dependency lookup. Apply the same link and Git checks to recovered output as to fresh output. A linked cache once exposed another checkout's files to cleanup.
- Pass `--force` when you run a stage directly. For a [resumed run](../../../DEVELOPMENT.md#resuming-checks), verify the planned targets and distinguish executed checks from restored results. Never reuse integration, performance, screenshot, coverage or mutation results.
- Declare the module type in CLI fixtures with extensionless Node scripts. The Moon stub inherited an ES module parent and failed on `require` before recording any arguments. Run the CLI test in `check.test.ts` and check the recorded calls with and without `--force`.

## 3. Read a failure

| Signal | Where to look | Usual cause |
| --- | --- | --- |
| `plan` job ran the full suite | `Full suite:` line in its log | Deletion, move, shared config, protocol change or an input Moon cannot place |
| `verify` group failed | The Moon task name in the log | Rerun that task alone with `--force` |
| `coverage` failed | `coverage/rust.json`, `coverage/node.lcov`, `coverage/ui/` | New code without a test, or a protected module below its floor |
| On Windows, the scoped library baseline in `context-unifier.test.ts` always fails with “Contexts changed” | A long temporary folder path. The same build failed at 109 characters and passed at 42 | Point `TEMP`, `TMP` and `TMPDIR` at a short, task-owned folder and run the test alone before looking for a product change |
| A mutation baseline cannot import a package in CI | The owning workspace lacks a dependency in the [filtered install](../../../.github/workflows/quality.yml) | A full local install can hide missing workspace links. In a clean checkout, use the exact `mutation-cases` frozen install, set `MOON_SKIP_INSTALL_DEPS=javascript` and run the affected suites. Keep the [workflow test](../../../.github/quality/repository/workflows.test.ts) in sync |
| A mutation stops compiling after a reply type changes | Check both sides of the replacement. A GitHub mutation still matched the operation but returned JSON instead of a typed receipt | Run the [target check](../../../.github/quality/mutation-target.test.ts) and the affected mutation suites. Require the intended assertion to fail after a successful build |
| A story passes its unit fixture but fails in Electron | Compare the captured command before serialization. The GitHub fixture and checker both omitted an explicit `trackedId: undefined` | Keep the exact request shape in [the fixture](../../../apps/desktop/tests/story-states.test.ts), reject a different destination and run `moon run desktop:test-storybook --force` |
| `mutations` failed on a baseline | The error appears before `Baseline passed for <file>` or `<label> baseline passed` | The test itself is broken or flaky. Fix it first |
| `mutations` failed on a mutant | The error appears after the baseline line, with no `Detected …` line | The assertion does not observe the operation, or a different assertion failed. Strengthen or target it. When an assertion inside `t.waitFor` never passes, Node reports only `waitFor() timed out`, without its message or `ERR_ASSERTION`. Wait for a result that arrives either way, then assert outside. See `settle` in [workflow actions](../../../apps/server/tests/integration/workflows/workflow-actions.test.ts) |
| `Update mutation target for <file>` | The source no longer contains the `from` text exactly once | Retarget the same operation. After editing a critical outcome in `story-states.ts`, run `moon run root:mutations --force -- stories` to verify that omissions and wrong payloads still fail. Moving the plan version check into a match changed rejection to a validity test. Force the current plan comparison to succeed and run `moon run root:mutations --force -- diff-comments` to verify that the stale quote assertion catches it. |
| Mobile site score near 0.70 with a 10 s unattributed task | A Lighthouse trace saved with `--save-assets` | A long `GPUTask` with almost no CPU time suggests a graphics-path stall. Follow [site performance](../../../DEVELOPMENT.md#site-performance) to compare the target branch before blaming the diff |
| Mobile blocking time fails on a hosted runner although the page did not change | The blocking time and timestamp of each report in the `lighthouse` artifact. The error lists the values sorted | Of 40 hosted measurements over the limit, 38 were the first page load on a fresh runner. The check now loads the page once before measuring. Keep that pass and the three measured runs. If a later run is slow too, look for a page change |
| A Node test passes alone and times out after others in its file | The time from restart to the first connected view | On restart the server reads every saved checkout with Git. The [worktree suite](../../../apps/server/tests/integration/projects/worktrees.test.ts) had saved about 30 projects by then. Reading them took up to a third of the one-second wait on a fast computer, which likely caused a hosted timeout. Give a test that waits for work on each checkout its own profile. Do not raise the wait |
| Typed text lands in the message box instead of a dialog | The failure snapshot shows the text in the wrong field | A closing menu returned focus on a timer after the next dialog had opened. Pass `onCloseAutoFocus` through [`preserveNewFocus`](../../../libs/client/src/app/focusPrompt.ts). Dispatch both keys in one page call to reproduce it, as [the reference journey](../../../e2e/conversations/references.spec.ts) does |
| A story fails on a detached element after a UI dependency update | A trace of the story's clicks and DOM changes | Effect timing changed and play held the old node. Query the element again instead of keeping it. The shared Storybook preview runs mount effects before play. Do not add sleeps |
| A GitHub description moves after the story finishes or a reply detaches during text selection | Delay the Answer module and run Draft Pull, Review Merge, Linked Issue and the [desktop text menu test](../../../apps/desktop/tests/window/text-menu.spec.ts) | The loading text and rendered paragraph can contain identical words. [Wait for the rendered paragraph](../../../libs/client/src/workspace/Github.stories.tsx) before comparing images or selecting text. |
| An interaction passes with the wrong payload | The story and its [outcome test](../../../apps/desktop/tests/story-states.test.ts) | Matching assertion names alone allowed swapped arguments. Follow the [Storybook procedure](../../../DEVELOPMENT.md#storybook). Compare actual arguments and test a wrong target with the same number of calls. Run both `desktop:test` and `desktop:test-storybook` with Moon. |
| A test passes locally and times out on a hosted runner | The step that waited, its limit and the `verify-e2e-*-failures` artifact | Node’s `t.waitFor` gives up after one second, which is too short for an agent to start. A reply’s text can also arrive before its turn ends, and a saved draft can move a sidebar row from under the pointer. Wait for the state the next step needs. To reproduce the race, delay the scripted agent’s end of turn. The runner’s 1024-pixel display also hides the thread list beside an open panel, and Markdown drops a backslash from paths such as `D:\a\_temp`. Reproduce those with `setViewportSize` and a temporary folder that starts with an underscore |
| A queued workflow action is missing | The second viewer’s latest jobs patch in [workflow actions](../../../apps/server/tests/integration/workflows/workflow-actions.test.ts) | The scheduler sleeps for one second between passes. The default wait expired before the step was saved and enqueued. Allow time for the next pass and check the workflow IDs, labels and running states before cancellation and restart. Reproduce by briefly holding a write transaction on the disposable database after starting the second workflow. |
| Handoff finds a busy parent after cancelling a child | The parent’s completion notice and latest chat in [agent tools](../../../apps/server/tests/integration/agents/agent-tools.test.ts) | The child can stop before the parent processes its notice. Delay the scripted cancellation and the parent’s reply to reproduce it. Wait for the matching completion ID and `canHandoff` before reading the result and handing off. |
| Visual diff | `apps/desktop/test-results/visuals/` | Check the host’s [reference set](../../../DEVELOPMENT.md#visual-baselines) and verify the same story in normal and coverage builds. Never copy another platform’s image or update in CI |

Never lower a threshold, skip a selected check, loosen an assertion, add an exclusion or delete a test to get green. If a check is wrong, fix the check in its own commit with a test that shows why.

## 4. Add a mutation case

Add a case for a critical write, permission, ordering or privacy rule. The [runner](../../../.github/quality/run-mutations.ts) and [planner](../../../.github/quality/mutations.ts) share the [feature definitions](../../../.github/quality/mutations). Choose the case type by where the assertion lives.

| Cases | Mutates | Runs |
| --- | --- | --- |
| `node` | A TypeScript module | One named Node test in a disposable copy |
| `rust` | Server source | One exact Rust test. The runner selects the `websocket` or library target from `spec`. Pair a library test with a real caller test. |
| `client` | Server source | A Node integration test against a rebuilt server |

Follow the [mutation build and lock rules](../../../DEVELOPMENT.md#mutation-builds). Keep one writer per target and source copy. Copy the pristine server before editing. Only its baseline can overlap compilation. Await both before running the mutant and await Cargo before unlocking on failure. Test ordering and failures with [mutation-target.test.ts](../../../.github/quality/mutation-target.test.ts). Compare suite and detection counts including duplicates independent of worker order.

Run `moon run root:test-mutation-cache --force` with a conflicting Cargo build directory. Require locked paths, incremental cleanup and rejection of linked directories. Keep `CARGO_INCREMENTAL=1` scoped to the mutation step. Benchmark both settings with warm dependencies and fresh source copies.

Node loads the entire file before filtering names. Keep independent tests beside their modules. Follow transitive imports. List copied files in `imports` and other inputs in the suite’s `dependencies`. The watch tests loaded shared models through package links, so a copy worked while a model edit skipped the suite. Check affected and unrelated Git diffs in the [planner tests](../../../.github/quality/plan.test.ts). Keep the feature files in `mutationTool` so editing a case selects every mutation shard without triggering unrelated jobs.

1. Choose a `from` pattern that matches exactly once and removes the operation while keeping the syntax valid. The mutant must compile. Match whole identifiers in regular expressions. The send check for `generation` once matched the end of `draft_generation` in the dictation check too. Keep the word boundary and run `moon run root:mutations --force -- queue` to prove the stale send still fails.
2. Give the assertion a unique `message` or list of `messages`. A log once made an unrelated failure count. Counting every TAP error also rejected a valid `assert.doesNotReject` failure because Node printed its cause under `actual`. The [runner controls](../../../.github/quality/clean.test.ts) check the primary diagnostic, misleading output, survivors and timeouts.
   For `rust` cases, use `assert_eq!` with the expected value and that message. A delegated permission test once panicked at `expect_err` when the guard was removed. The runner requires the equality diagnostic too. Compare the optional error directly so an unexpected success reaches the assertion.
3. Specify the source and exact test file in `file` and `spec`. Node can count a nonmatching file as a passing subtest. Keep the suite name when splitting files. Compare test names and run all its cases. Use `shared` in [mutation-case.ts](../../../.github/quality/mutation-case.ts) for server modules that must select every Rust suite. Register a new suite in one shard, using recent hosted times to choose the lightest. The [inventory tests](../../../.github/quality/mutation-target.test.ts) check that each input exists and the [Moon task](../../../moon.yml) covers it independently.
4. Prove it. Run `moon run root:mutations --force -- <suite>`. Expect a baseline line, then `Detected omitted operation in <file>` or `Detected missing <label>`. Then revert the fix in a scratch copy and confirm the test fails with your message.
5. Run `moon run root:test-quality root:typecheck --force`. Node strips types and can miss a wrong `spec` type. Keep case details in the executable test. Update the [gate description](../../../DEVELOPMENT.md#coverage-and-regression-checks) only if the pass criteria change.

## 5. Change what CI selects

Run `moon run root:plan` to inspect the local selection. Separate Moon runs repeated protocol generation for compatible groups. Keep those targets in one graph and give each shard, scoped coverage report and mutation selection its own passthrough arguments. Check both paths in [check.test.ts](../../../.github/quality/check.test.ts).
- Declare every file a task reads in its Moon `inputs`, including fixtures, guides and skills it parses. Follow the [Tuki Moon skill](../tuki-moon/SKILL.md#check-the-graph-and-the-result) to check the resolved task.
- Edit [`plan.ts`](../../../.github/quality/plan.ts) only for paths Moon cannot express. Add a case to `plan.test.ts` that builds a real Git diff for the new path and asserts the selected jobs. Include a path that must still select the full suite.
- A docs capture edit once selected every mutation because the planner did not recognize the script. Only list audited scripts and policies in `plan.ts`. Check the required Moon edges, each site for its own preview tests, both sites for the [shared helper](../../../.github/quality/site-preview.ts), and a mixed diff with a protected operation in `plan.test.ts`.
- Keep runtime variables out of the file query and in the execution hash. Hosted runner variables once selected the desktop package test even after its prompt peer input was removed. In the [planner tests](../../../.github/quality/plan.test.ts), set the packaging variables, remove the fixture input and check that the planner falls back to the full suite.
- Shared configuration, protocol changes and unknown inputs must keep selecting everything. A narrower plan needs a test that proves what it can no longer affect.
- Limit reuse to deterministic builds, static checks and the documented output-free unit suites. Exercise a failed task, a small committed fix, missing outputs, changed runtime and force with `node --test .github/quality/check.test.ts`. Prove that independent work is restored while affected dependents run. Check the two Playwright project lists against all shards by name.
- A failed worker cancels its own run, so GitHub can report that job as cancelled. Look for a step with the conclusion `failure` before calling a cancelled run superseded or a test stable.
- When raising a worker count, keep timed checks in their own serial group. Repeat the check on several hosted runners, count every failure and compare the test names with the serial run. A faster local run says nothing about four hosted CPUs.
- A description edit used to supersede the required title check. Keep its skipped job name and concurrency group separate. Test combined edits too. Check that `verify` rejects missing license jobs and missing mutation shards when selected, even when the standalone mutation gate is skipped. Compare a main push with the last successful push so a cancellation cannot drop changes. Test an absent or unrelated baseline and the cumulative diff.
- Keep Quality concurrency scoped to the event and ref. Superseded runs once queued three `always()` gates after the workers stopped. Verify cancellation alone skips the gates and a failed dependency still reaches its gate. Check the worker and gate conditions in `repository/workflows.test.ts` and compare the jobs of consecutive runs on one PR.

## 6. Record the evidence

Fill the **Verification** and **Coverage and failure cases** sections of the [PR template](../../../.github/pull_request_template.md) with the following evidence.

- The tested revision, the commands and their results, and the printed mutation suites or the reason for a skip.
- The regression and the assertion that catches it, with a short, sanitized excerpt of the assertion that failed before the fix. Keep raw logs out of the PR.
- Scripted and real-provider evidence, labelled separately. Skipped checks and residual risk.
- If `main` moved, name the compared commit, combined tree and focused results. Explain why hosted checks apply or link the new run. Follow the [integration rules](../../../AGENTS.md#before-merging) to avoid cancelling valid runs.

Complete the [project context review](../../../AGENTS.md#project-context-review). For every fixed anti-pattern, show the narrowest guard failing on the old code. Use lint or types for syntax, [repository checks](../../../.github/quality/repository) for guidance, a regression for behavior, a mutation for a critical operation and a planner test for missing inputs.

## Regression checks by area

Use these checks alongside the [regression index](../../../AGENTS.md#regression-cases). Keep detailed sequences and expected values in the linked tests.

### Agent sessions and replies

- In the [handoff journey](../../../apps/desktop/tests/agents/handoff.spec.ts), overflow the composer. Check focus, caret, scroll, immediate typing and rendered text after a fence. Send unchanged with an earlier **Next task** and check trimming still yields **Continue conversation**.
- Count warnings across the entire view in the [sign-in journeys](../../../e2e/agents/failures.spec.ts). Require one at startup, after send or mid-reply. Check both viewers retain interrupted work and file counts.
- Exercise session options through [both ACP versions](../../../apps/server/tests/integration/agents/session-options.test.ts). Inspect serialized lists, reject duplicates before map conversion and keep input out of errors.
- In the [session journey](../../../e2e/conversations/sessions.spec.ts), hold import for cancellation and reopen to check original message times instead of import times.
- In [message search](../../../apps/server/tests/integration/conversations/message-search.test.ts), wait for actual parent selection before continuing. Verify the child’s parent ID and draft from a second viewer. An early reply can leave the empty thread selected.
- Wait for running status before checking unsupported steering. Deliver idle and reply together in both orders. Count one prompt. Persist only injections confirmed before idle.
- Across restarts, wait for both `session/cancel` in the adapter log and Ready after Stop. Delay logging to catch cancellation leaking into the next sequence.
- In [prediction tests](../../../apps/server/tests/integration/conversations/predictions.test.ts), hold settings after resume. Require live confirmation before prompting. Keep the exact message paused across mode changes and retry with original settings.
- Delay the answer after logging the prompt. Wait for the new answer and Ready before disconnecting so teardown releases the agent. Run model and effort changes together.
- Wait for the workspace document in [the desktop fixture](../../../e2e/fixtures/scripted-workspace.ts) before routing requests. Otherwise Electron can replace mocks on Windows. Check cached dates in the [handoff test](../../../apps/desktop/tests/agents/handoff.spec.ts) and interception before releasing scores in [session options tests](../../../e2e/conversations/session-options.spec.ts).
- Run the scores mutations against [catalog tests](../../../libs/client/src/chat/codingScores.test.ts). Reject conflicting ID and version matches, misleading aliases and malformed rows that would replace usable data.

### Delegation and linked hosts

- A draft once rejected 16,001 Hebrew letters by counting UTF-8 bytes. In the [delegation tests](../../../apps/server/tests/integration/agents/delegation.test.ts), send multibyte text through MCP as a draft and an immediate task. Count code points before trimming. Check the saved draft, full child reply and byte-limited result at the parent.
- In [partial group waits](../../../apps/server/tests/integration/agents/delegation.test.ts), observe permissions and sibling completion concurrently by ID with the agent startup budget. Hold the first reply for the second approval and check only the unread result wakes the parent.
- A ready reply without cancellation can still have live work. In [thread actions](../../../apps/server/tests/integration/conversations/thread-actions.test.ts), archive the parent while a tool or terminal runs without a grant or background list. Verify the child stays active until completion. Check replay and disconnect clear liveness in [transcript tests](../../../apps/server/src/runtime/conversations/transcript.rs).
- In the [delegation tests](../../../apps/server/tests/integration/agents/delegation.test.ts), reject unavailable models without orphaning a task. Check counts and adapter requests for unknown IDs, omitted current choices and preview failures. Without preview, confirm the exact selection before prompting.
- In the [linked host tests](../../../apps/server/tests/integration/pairing/hosts.test.ts), revoke a grant and reuse the host ID with a new invitation. Check that old controls and late task receipts cannot affect the replacement. Keep active and offline links distinct from confirmed revocations.
- Use separate clones in the same tests. Require a fetch of a missing commit, OS rejection before branch creation and unchanged originals. Check multibyte title and task limits through the socket and emoji in the dialog. Keep byte-limited answers valid.
- Before ranking workers, reject nested roots and exact or prefix branch conflicts in both directions. Test usable siblings, Git case settings, Unicode folding and macOS canonical names with precomposition off. Use a separate parent for Unicode cases to isolate capacity. Force registration failure and compare branches and checkouts before retrying.
- Hold the parent busy from launch through reservation release. Read the result before idle. The hosts mutation must detect duplicate notices. Count background children after foreground completion, retest capacity after source restart and revoke before idle to block automatic prompts.
- Run `moon run cli:test-startup server:integration-pairing`. Check hidden links and the exact `TUKI_LINKED_HOSTS=1` message in the [restart test](../../../apps/server/tests/integration/pairing/hosts.test.ts). Verify exit status and JSON with linking off and with `--local` in the [CLI journey](../../../apps/cli/tests/journey.ts).

### Edit counts and file approvals

- Identical-looking patch rows can hide a line-ending conversion. Compare the original and proposed text before rendering. Check both directions and cancellation in the [checkpoint journey](../../../e2e/conversations/code-checkpoints.spec.ts). Verify that a [chat-only phone](../../../apps/server/tests/integration/pairing/phones-workspace.test.ts) receives only additions, without the conversion summary. Include bare CR in redaction tests because the diff writer treats it as a row boundary.

- In the [work summary journey](../../../e2e/conversations/work-summary.spec.ts), count distinct completed edit paths separately from Git paths. Preserve unknown counts. Check chat-only access, restart and refresh after commit. In the [background tool test](../../../apps/server/tests/integration/conversations/thread-actions.test.ts), finish an earlier tool during a new reply and verify only the original row gets credit.
- Open **Run project** from the card on desktop and web. Distinguish it from generic actions by choosing **Use this address**. Check the local field and block untrusted commands.
- In [approval tests](../../../apps/desktop/tests/agents/permissions.spec.ts), distinguish preview failure from denial in the agent reply and chat notice. Check the native path appears once. Use **Deny** for file creation and replacement, then check absence or unchanged bytes.
- Capture the original bytes before approval. In [code checkpoints](../../../apps/server/tests/integration/projects/code-checkpoints.test.ts), race replacement, creation and untracked edits. Check files, checkpoint list and chat-only redaction. In the [approval journey](../../../e2e/conversations/code-checkpoints.spec.ts), disambiguate duplicate paths and check both ends and bounded element count on long patches.
- In [workspace tests](../../../apps/server/tests/integration/workspace/workspace.test.ts), stage literal Unix names alone and in mixed lists to catch Windows-only restrictions. In [diff feedback](../../../e2e/conversations/diff-feedback.spec.ts), toggle headers, edit a pending comment and verify the shared draft.

### Worktrees and Git

- In [worktree tests](../../../apps/server/tests/integration/projects/worktrees.test.ts), hold Git open across a restart on Windows. Refresh until the access warning clears and the checkout is free before removing it.
- Git can skip directories successfully. Force a warning and deep untracked file. Check Changes, delete preview and stale refusal preserve files and registration. For WSL, reopen both UNC spellings and compare identity, preferences, terminal directory and ownership advice.
- Select the original project by workspace after opening a linked folder last. Compare its checkout list before and after linked project removal to catch stale selection.
- Share the whole-index and pending operation checks across settlement, removal preview and final removal. In the [worktree tests](../../../apps/server/tests/integration/projects/worktrees.test.ts), hide edits with `assume-unchanged` and `skip-worktree`. Also resolve a merge and a cherry-pick with the local version. Even with empty status, settlement must report hidden changes as unknown, flag unfinished operations and reject an earlier clean review.
- Check the removal explanation and submit an earlier clean confirmation. Verify the file, Git operation and managed registration survive. Retry after the checkout is clean.
- In [workspace tests](../../../apps/server/tests/integration/workspace/workspace.test.ts), stage conflict markers and fix only the working copy. Require a warning on the staged file and reject stale approval after index changes. Run the merge mutation. Compare index and files with Git’s automatic result before offering Abort, including hook failures.
- Use two viewers and change a resolution or hidden flag beyond the first index buffer. Reject stale discard. Check the diagnostic tail and masked credentials after long hook output.
- In the [large list journey](../../../e2e/conversations/workspace-disk.spec.ts), interleave root files and folders. Check the first visible filename, filter and stage by keyboard. Compare **Next unread** order in [review tests](../../../libs/client/src/workspace/diffProgress.test.ts).
- Run `moon run cli:test-startup desktop:test-startup`. Require zero projects then one after adding a folder in the [CLI journey](../../../apps/cli/tests/journey.ts). Filtering scratch folders there must preserve them at first launch and offline reopen in [desktop startup tests](../../../apps/desktop/tests/packaged-startup.test.ts).

### Browser controls and feedback

- In [launch tests](../../../apps/server/src/browser/chromium.rs), distinguish early browser exit from timeout. Inject private loader text and show only known libraries and install steps. Check download status only on cold install.
- In the [comparison journey](../../../e2e/browser/comparison.spec.ts), wait for canvas pixels to match the restored viewport before navigating. The button updates before the frame.
- Render the review dialog directly in [Screenshot Attached](../../../libs/client/src/browser/BrowserPanel.stories.tsx). Check rejection, retry, note and image. Cancel from Phone Comparison. Run both the inventory and [built stories](../../../DEVELOPMENT.md#storybook).
- In [browser feedback](../../../e2e/browser/feedback.spec.ts), capture before the dialog hides the guest. Verify the document revision and element in the isolated world before saving. Reject replaced nodes, changed properties or stacking, hidden controls and remote closure on both hosts. Keep stale notes copyable.
- Keep discard confirmation inside the modal. Test Escape, reload, focus and pending Add. In [feedback tests](../../../apps/server/tests/integration/conversations/diff-comments.test.ts), refuse a save and check exact notes, marked bytes and unchanged prompt count across retry, restart and another viewer. Run both attachment and rollback mutations.
- In [browser interactions](../../../e2e/browser/interaction.spec.ts), check the native view hides behind each dialog. Check streamed field values, widths and stale options. Preserve per-viewer selection and background agent tabs. Count destination requests and initialize adopted main frames for early downloads. Reject late input in the [browser socket test](../../../apps/server/tests/browser.rs). Check ordered presses, click counts and buttons in [CDP tests](../../../apps/server/src/browser/cdp.rs).
- After tab setup changes, check every scripted setup command in the [MCP cancellation test](../../../apps/server/src/mcp.rs). Hold layout and ensure Stop clears both tab and grant.
- Keep the socket responsive to [page dialogs](../../../e2e/browser/page-dialogs.spec.ts) during navigation, stale replies and closure. Never expose the app bridge to guests. In [agent pages](../../../e2e/browser/agent-pages.spec.ts), defer cancellation until the tool returns and reuse the tab and grant. Check edited fields after following links. Move incidental focus off the frame for stable captures.
- In the [native browser journey](../../../e2e/browser/interaction.spec.ts), wait for model assignment before opening **Agent account**. Check each dialog and guest independently because a menu can briefly hide the guest too.

### Website permissions and popups

- In the [popup journey](../../../e2e/browser/documents.spec.ts), wait for **Reload** before leaving a tab, after reselecting it and before pending navigation. Titles and spinners can precede handlers. Delay the button through load, verify a distinctive pixel at the native or streamed control, click once and count requests and opener replies.
- In [website tests](../../../e2e/browser/documents.spec.ts), keep request interception for HTTP authentication. Cancel before success. Match the reported PDF frame without querying a paused page. Check rendered pixels. Delay a 401 across input and tab switches. Require private background indicators, prompts and cancellation for the intended viewer.
- In the [socket test](../../../apps/server/src/browser/socket.rs), finish stale verifications and relay replacements out of order. Keep registration pending during navigation. Hold the opener response and verify both selections. Route the popup and its sign-in to the clicker and the original certificate prompt to its sender.
- In [popup events](../../../apps/server/src/browser/events.rs), pause new targets until admission. Combine `Network.setBlockedURLs` and `Fetch.enable` for initial requests and blank popups. Wait for resume before closing refused or failed targets to avoid freezing the opener. Test links without openers. Count zero denied requests and one allowed request, including first-response challenges.
- Headless Chromium can omit the first `frameStartedLoading` for a `noopener` popup. Check the first published state before sending any frame events. Hold the response in the [popup journey](../../../e2e/browser/documents.spec.ts) and verify **Stop loading** closes the request. A resize once blocked that click. In a separate run, select phone width before releasing the response and check the page reports 390 pixels after loading.
- Retry the missed resize when a headless stream finishes its initial load. Resizing on every navigation once blocked **New browser tab** during delayed sign-in. Keep that ordinary link response pending until the new tab opens.
- On desktop use the event frame ID without waiting for page commands. Hold the popup event in the app until the request arrives within the 1.5-second click lifetime. Check the address and **Stop loading** before responding. Switch away, resize from another viewer and check the opener still paints. Also release after a fast load and after closure to catch stale spinners or phantom tabs. Run the browser-security mutations.

### Terminal and viewer readiness

- Show buffered warnings before fitting the terminal to prevent Windows redraw from hiding errors. Check [Preview unavailable](../../../libs/client/src/projects/ProjectActions.stories.tsx) and repeat the [occupied preview test](../../../apps/desktop/tests/projects/actions.spec.ts) with several workers. Require warning, command error and exit code.
- In [terminal output](../../../e2e/conversations/terminal-output.spec.ts), advance to a differently capitalized second match as Find resizes. Check **Add selection to message**, both drafts and no send.
- Verify the original shell and input after [reconnect](../../../e2e/pairing/workspace.spec.ts). Check [expiry, revocation and second-viewer denial](../../../apps/server/tests/integration/pairing/phones-workspace.test.ts). Exclude [sign-in traffic](../../../apps/server/tests/integration/agents/account.test.ts) from recovery.
- The desktop composer can appear before the browser address. Open a second viewer with [openBrowserViewer](../../../e2e/fixtures/scripted-workspace.ts). Wait for the browser descriptor to match the current API process and port before navigating. In the [workflow editor tests](../../../e2e/workflows/workflow-editor.spec.ts), reopen the saved run in the browser after restarting the desktop.
- Use [runShellCommand](../../../e2e/fixtures/desktop.ts) for interactive shells. Inherited PSReadLine can stall input. Clear module paths in the [test environment](../../../e2e/playwright.config.ts) and check mixed case in [launch settings](../../../e2e/fixtures/launch-settings.test.ts). Verify output and program response before paste or reconnect. Match tab number and selection when titles change. Keep login and project readiness separate.

### Themes, contexts and drawings

- Closing a side tab once deleted private drawings and another viewer's pending text because the server saw an empty draft. In the [whiteboard journey](../../../e2e/conversations/whiteboard.spec.ts), reopen the sketch after reload and inspect the frames. In [side tabs](../../../e2e/conversations/side-tabs.spec.ts), hold the edit until a later change from the closing viewer arrives. Check [published boards and unused neighbors](../../../apps/server/tests/integration/conversations/side-chat.test.ts) separately.

- When testing [Stop syncing](../../../apps/server/tests/integration/agents/context-unifier.test.ts), retain the original review while a background copy refreshes. A new review masks stale checks on copy hashes. Check that changing the owning folders still blocks removal.
- Partial themes inherit colors. Check Undo remains readable in the [theme journey](../../../e2e/conversations/themes.spec.ts) and works in both viewers after a rejected change.
- Check storage before viewer fallback can mask a skipped migration. Run the [migration test](../../../apps/server/tests/integration/agents/agent-tools.test.ts) and the agent-tools mutation.
- [Import both readable and low-contrast palettes](../../../apps/desktop/tests/settings/preferences.spec.ts). Check the selected theme, visible rejection and recovery inside Settings.
- Compare wrapped text and connectors in the attachment and saved drawing. Verify invalid final shapes and both binding ends in [tool tests](../../../apps/server/tests/integration/agents/agent-tools.test.ts). Drag a box in the [whiteboard journey](../../../e2e/conversations/whiteboard.spec.ts) and read back positions to catch detached labels.

### App permissions and storage

A page effect can run again on reconnect or invalidation. Restrict it to explicit reads, including nested actions. Check [negative type cases](../../../libs/client/src/apps/requests.types.ts) with `moon run client:typecheck` and [drop a write reply](../../../e2e/settings/lab.spec.ts) after the server accepts it. Verify the refreshed list and count the writes on the wire. See the [protocol rules](../../../libs/protocol/README.md#rules-and-pitfalls) for checking the payload itself.

- Read a deleted ID via the same [app queries](../../../apps/server/src/mcp/apps/query.rs) used before deletion. Lists alone miss direct access. Run the app-storage mutations for these cases.
- Send raw duplicate keys in the [scripted app request](../../../apps/server/src/mcp/apps/tests.rs) before map conversion. Reject preview and proposal, then stage a valid draft. Revoke during upload. Expect HTTP 401 and no event.
- For [builder proposals](../../../apps/server/src/mcp/apps/tests/builder.rs), reveal hidden fields and inspect draft and checkpoints before approval. Recover the oldest retained revision before pruning.
- Turning off Apps unmounted the record form and Retry kept reading an obsolete version. In the [Apps journey](../../../e2e/conversations/apps.spec.ts), toggle from the other viewer and delay a create reply. Resume only the same host, app, publication, view and row revision. Publish and restore with hidden fields. Check the saved values after restart, the copyable edits and the disabled stale writes. Keep transient Retry in the [rejected edit story](../../../libs/client/src/apps/PersonalApps.stories.tsx).
- In the [app builder](../../../e2e/conversations/apps.spec.ts), type a follow-up before the first save. Check that it follows the new app ID, the next app starts empty and the latest reply is visible at narrow widths. Fail a reopen with unsaved edits. Until the published fields load, removal and type changes must stay unavailable. Retry and publish the retained edit.
- Compare [design actions](../../../libs/client/src/apps/design.test.ts) by kind and field ID. Identical labels once hid a changed toggle target. Send duplicate keys and positional arrays in [raw saves](../../../apps/server/tests/integration/workspace/app-builder.test.ts) before reserialization can hide them. Check the draft and history after rejection.
- In [app chat](../../../apps/server/tests/integration/workspace/app-chat.test.ts), check selected IDs and untouched rows after follow-up and mixed Full Auto batches. Hold a SQLite writer and observe the new revision elsewhere. Reject Stop by turn ID during saving and verify one exchange after release. Check narrow approval and access reset after editing in the [workspace journey](../../../e2e/conversations/apps.spec.ts).
- Change the last of 50 selected rows during [app chat review](../../../apps/server/tests/integration/workspace/app-chat.test.ts). Verify rollback for stale input and ignored exchange inserts, then retry. In the [turn tests](../../../apps/server/src/runtime/apps/mod.rs), race approval against the ticket deadline and check that late expiry leaves a save alone.
- In [app writes](../../../apps/server/src/mcp/apps/tests/writes.rs), mix automatic creation with a reviewed edit. Check storage before approval. Change settings away and back to invalidate approval. Signal shutdown on either side of a blocked transaction without polling the caller. Compare stored rows with the reported result.

### Workflows and browser access

- In [workflow tests](../../../apps/server/tests/integration/workflows/workflows.test.ts), queue distinct signed events during approval. Check order, duplicate replies and retry after capacity frees across restart. Run the queue boundary mutation. Rotate native keys in a disposable profile with traces off. Never print the key. Delete the workflow to retire it.
- In the same suite, block edits during a gate and reject stale revisions. Edit while idle and restart. Check paused triggers, actual child model and preserved step labels for reused IDs. Run the workflow mutations.
- In [capacity tests](../../../apps/server/tests/integration/workflows/capacity.test.ts), reject edits during a capacity wait and preserve queue time. A missing-agent schedule has no run yet. Switch agents and check the trigger stays paused after restart.
- Group before limiting the [recent list](../../../libs/client/src/model/home.test.ts) to eight. Open an older scheduled run and check the selected thread ID.
- Distinguish expiry from revocation. Check the original browser deadline against the device list and after reconnect. Shorten only a disposable browser grant and reconnect before timing out, since a live socket retains the deadline it authenticated with.
- Run `moon run cli:test-startup`. Compare the [CLI pairing journey](../../../apps/cli/tests/journey.ts) grant and deadline with both device lists. In the [phone browser journey](../../../e2e/pairing/phone.spec.ts), store only the offline deadline. Keep cookies inaccessible to scripts and clear the deadline on expiry or revocation.

### Sidebar project actions

- Expand only the idle label to avoid overlapping actions. Check positions across focus in the [navigation story](../../../libs/client/src/app/Navigation.stories.tsx), first click from outside in the [resources journey](../../../e2e/conversations/resources.spec.ts), and folding and context menus in the [desktop thread tests](../../../apps/desktop/tests/conversations/threads.spec.ts).

### Nightly upgrades

- Linux relaunch restrictions can prevent FUSE mounts. Start the AppImage directly after shutdown and lock release. Run [restart tests](../../../apps/desktop/src/main/updates.test.ts) and upgrade to a newer signed package. Verify automatic reopening, version and draft.
- Keep the signing key in the publish job’s nightly-signing environment. Require and pass only `TUKI_UPDATE_SIGNING_KEY` through the [named secret mapping](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows). Verify both ends in the [workflow test](../../../.github/quality/repository/workflows.test.ts). After release workflow changes merge, dispatch Quality on main and verify nightly.json with the desktop public key.
- Wait a bounded time for Windows shutdown. Never terminate another profile. Test the [two-build upgrade](../../../apps/desktop/README.md#nightly-updates) on a disposable machine and run [publication tests](../../../.github/quality/nightly.test.ts) and [verification tests](../../../apps/desktop/src/main/nightly.test.ts) with temporary keys.
- Check unselected background work in [thread actions](../../../apps/server/tests/integration/conversations/thread-actions.test.ts). Recheck ownership after server takeover in [desktop restart](../../../apps/desktop/src/main/updates.test.ts). Use the packager cache and verify the previous executable in the hosted installer test.

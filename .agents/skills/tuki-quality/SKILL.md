---
name: tuki-quality
description: Choose, run and interpret Tuki's quality checks (verify, coverage, mutations, the CI planner) and extend them. Use before calling a Tuki change done, when a Quality job fails, when adding a mutation case or regression test, when changing Moon inputs or the planner, or when writing the Verification section of a PR.
---

# Tuki quality checks

Tuki proves a change with regression tests that fail for the right reason, coverage floors, mutation cases that remove a real operation, and a planner that selects only what a diff can affect. [AGENTS.md](../../../AGENTS.md) owns the rules. The [development guide](../../../DEVELOPMENT.md#coverage-and-regression-checks) owns the thresholds and the CI layout. This skill is the procedure. Copy nothing from them. Link instead.

## Verify edit counts

A single file can have staged and unstaged rows, and an agent may edit it repeatedly. Counting rows mixes unrelated Git changes with agent work. In the [work summary journey](../../../e2e/conversations/work-summary.spec.ts), compare unique paths from completed edits with the distinct paths in Git. Preserve an unknown count when the agent omits paths. Verify the result after restart and check which actions a chat-only phone can use. Refresh the Changes panel after committing and check the card too. Separate refresh state once left a stale count. An ACP tool can finish during another prompt. In the [background tool test](../../../apps/server/tests/integration/conversations/thread-actions.test.ts), check the original row and make sure the new reply receives no edit count.

## Agent changes and session setup

Preparing a new thread assigns a session ID and dismisses an account dialog opened against the old state. In the [browser visibility journey](../../../e2e/browser/interaction.spec.ts), wait for the scripted model to appear before opening the account. Check the dialog itself alongside the native view so a transient menu cannot satisfy the assertion.

- A partial palette once hid its own Undo button. Check inherited colors as well as overrides. In the [theme journey](../../../e2e/conversations/themes.spec.ts), verify the notice in both viewers, reject an unreadable replacement and undo the earlier change.
- A viewer fallback can hide a missing theme migration. In the [migration test](../../../apps/server/tests/integration/agents/agent-tools.test.ts), check the stored theme before comparing both viewers with the saved palettes. The `agent-tools` mutation skips migration and must fail on the stored theme.
- A rejected palette once showed its error behind Settings. [Import both readable and low-contrast palettes](../../../apps/desktop/tests/settings/preferences.spec.ts), check the selected theme, then verify the visible error and recovery in Settings.
- Session setup once saved a server list that failed only at connection. Exercise the example through [both ACP versions](../../../apps/server/tests/integration/agents/session-options.test.ts). Check the serialized lists, reject repeated fields before a JSON map can discard them and keep input values out of errors.
- Replaying messages once displayed the import time on every row. In the [session journey](../../../e2e/conversations/sessions.spec.ts), hold the import open to check cancellation, then inspect the message times after reopening. A session update time is not a message time.
- A fixed label size once clipped text on the board and drew it across arrows in the picture. In the [whiteboard journey](../../../e2e/conversations/whiteboard.spec.ts), attach the picture before editing. Check wrapped text and both connector ends after saving.

## File approvals and review

A failed preview once looked like a user denial because the host dropped the reason. In the [approval tests](../../../apps/desktop/tests/agents/permissions.spec.ts), check the agent reply and a separate chat notice for an unsupported file. Verify that denial leaves the file untouched and a read approval displays the native path once.

Capture the original bytes before showing a replacement. Reading them after approval once allowed an agent to overwrite a concurrent edit. In [code checkpoints](../../../apps/server/tests/integration/projects/code-checkpoints.test.ts), change the file with the approval open and check the bytes and checkpoint list after allowing it. Test a newly occupied path and an untracked file too. Keep removed lines out of chat-only device views. Check duplicate filenames across roots and child folders. Showing only the filename once hid which folder would change. In the [approval journey](../../../e2e/conversations/code-checkpoints.spec.ts), check both ends of a long patch and bound the rendered elements. A span per line once made the size limit ineffective for short lines.

When the file approval button became **Deny**, the desktop test still waited for **Cancel request**. In [desktop permissions](../../../apps/desktop/tests/agents/permissions.spec.ts), deny file creation and check the agent's reply and the file's absence. Deny replacement in the shared approval journey and verify the original bytes. Other requests can still offer **Cancel request**.

In [workspace tests](../../../apps/server/tests/integration/workspace/workspace.test.ts), stage literal Unix names both alone and beside ordinary files. Applying Windows stream and separator rules on Unix once blocked the entire list. In [diff feedback](../../../e2e/conversations/diff-feedback.spec.ts), toggle headers, keep an unfinished comment and edit it before checking the shared draft.

## Browser and terminal checks

In the [popup journey](../../../e2e/browser/documents.spec.ts), wait for the parent title and **Reload** before clicking. The first streamed frame once arrived before the button, so the only request was for the parent. To reproduce, send the title and a visible paragraph first, then finish the response with the button and its handler. Check that the child opens once and replies to the parent.

A page can keep receiving input even when a menu covers its slot in React. Check the visible Electron child view and the saved comparison in [browser interactions](../../../e2e/browser/interaction.spec.ts). Keep the selected tab in the viewer. Assert the agent tab stays in the background and the first window keeps its selection when a second viewer opens a tab. For streamed pages, check the actual control value and page width. Change an option value without changing its label and reject the stale choice. Count the destination requests as well as the tabs. Opening a replacement for a new target once sent the same request twice. Trigger a download in the child tab. It may have loaded before event tracking began, so initialize its main frame when adopting it. In the [browser socket test](../../../apps/server/tests/browser.rs), reject late mouse, key and paste events after a viewer stops watching, when the native file chooser may be available again. Mouse events need the platform click count and pressed buttons. An asynchronous send per event once reordered presses and releases. Check the outbound order in [CDP tests](../../../apps/server/src/browser/cdp.rs).

A prompt can block the socket that must answer it. Test messages on initial navigation, stale replies and closing a tab in [page dialogs](../../../e2e/browser/page-dialogs.spec.ts). The guest preload may ask a website question but must never expose the application bridge. For Stop, let the scripted adapter finish cancellation only after the browser tool returns. Check that the same tab and permission work on the next turn in [agent pages](../../../e2e/browser/agent-pages.spec.ts). Follow a link in the visual and verify its edited field survives. If focus is incidental to the story, move it off the frame before checking the final link. Keyboard focus styling once varied between serial and parallel captures. For a dropped connection, verify the original shell process, input after reconnect, expiry, revocation and a denied second viewer. Keep sign-in traffic out of recovery.

In [website tests](../../../e2e/browser/documents.spec.ts), exercise both hosts with another viewer. A response-only Fetch pattern once missed HTTP authentication. Keep request interception enabled and cancel before testing success. Reading the frame tree while a PDF response was paused blocked the navigation that the read needed. Match the reported frame and check a rendered pixel on a real page. Hold a 401 until another viewer sends input and check who gets the prompt. Switch tabs before releasing the response. A background tab once missed its indicator when shared state arrived before the private challenge. Subscribe to the background tab's prompt and verify the indicator, then reopen it to cancel. A desktop popup once stayed behind its opener when the native view accepted input before its socket was verified. Hold registration while another viewer navigates, then check both selections after the click. In the [socket test](../../../apps/server/src/browser/socket.rs), finish an old verification after the replacement connects, both before and after disconnection. Replace the desktop relay with a reply in flight too. Resetting viewer numbers once let the previous relay register a viewer. The browser-security mutations remove each guard. A streamed popup once sent its request before Tuki could reject the tab. Keep new targets paused until the decision. Check zero denied requests, one allowed request, the opener reply, a challenge on the first response and both windows' selections. Test a link without an opener too. Waiting for its page commands before resuming the target can stall the opener. Run the browser-security mutations for certificate scope and private challenge replies.

Opening Find makes the terminal shorter. A delayed resize once cleared the first match and disabled **Add selection to message**. In [terminal output](../../../e2e/conversations/terminal-output.spec.ts), advance to a second match in the same frame as opening Find. Use different capitalization so restarting the search would append the wrong text. Check the enabled action, the exact selection in both drafts and that no message was sent.

## 1. Choose the evidence before writing code

On Windows, a Git process with the checkout as its working directory can temporarily prevent deletion while Tuki refreshes branches after restart. In the [worktree tests](../../../apps/server/tests/integration/projects/worktrees.test.ts), refresh the list on the file access warning, require both a free checkout and no blocker, then remove it once. To verify the timing, hold `git cat-file --batch` open there through the first list, close its input and check that the next list clears the warning.

Git can exit successfully after skipping a directory. An empty status once let Windows unregister a checkout while leaving files behind. In the [worktree tests](../../../apps/server/tests/integration/projects/worktrees.test.ts), force a warning, check Changes and the delete preview, then retry a previously clean removal and verify both the tracked file and Git registration survive. Exercise a deep untracked file separately on Windows. For WSL, open a disposable repository under both UNC spellings and check the same project, saved preferences, terminal directory and folder-specific ownership advice before and after restart.

In [partial group waits](../../../apps/server/tests/integration/agents/delegation.test.ts), an approval from one scripted agent once started a short deadline for a sibling that was still starting. Observe the pending permission and the other task's completion by ID in parallel, using the agent startup budget. Delay the first reply until the second agent requests approval and verify that only the unread child wakes the parent.

1. Name the observable effect and the state owner, as in [keep changes simple](../../../AGENTS.md#keep-changes-simple).
2. Find the row for the flow in the [regression cases](../../../AGENTS.md#regression-cases) table and extend that test file. Add a new file only when no row fits.
3. Write the assertion against the effect, not the acknowledgement. Read the state back on a fresh read or from a second viewer, check an unchanged neighbour and cover the stale, denied and malformed paths. See [test the effect of an action](../../../AGENTS.md#test-the-effect-of-an-action).
4. Reproduce the bug first at the boundary where it is observable. For agent and shared state flows, use the scripted adapter through the real WebSocket. Keep the failing output locally. A test that passed before the fix proves nothing.

When testing thread removal, distinguish live work from permission to stop it. An idle foreground reply once let a parent archive a child with a running terminal or tool because the agent offered no cancellation and omitted the background list. In [thread actions](../../../apps/server/tests/integration/conversations/thread-actions.test.ts), send each in-progress update without a cancel grant. Archive the parent, check the child from another viewer and finish the work before archiving the child. In the [transcript tests](../../../apps/server/src/runtime/conversations/transcript.rs), verify that replay and disconnection leave no live work.

| Area | Typical check | Focused rerun |
| --- | --- | --- |
| Rust server and protocol | `apps/server/tests/*.rs` and tests in each crate | `moon run server:test --force` for the server, `moon run protocol:test --force` for the protocol and `moon run server:test-browser --force` for Chromium |
| Shared state, delivery, tools | `apps/server/tests/integration/<area>/` with two real viewers | `moon run server:integration-conversations --force`, or the task for that area |
| Scripted agents | A display journey passed while the adapter read tools initialized only by `session/new` without checking that it had arrived. Assert session state before handling a prompt or reply. | Run `moon run server:typecheck e2e:typecheck --force` and the affected journey. The end-to-end project alone does not type-check the adapter. |
| Phone pairing through the web host | `apps/web/tests/integration/` | `moon run web:integration --force` |
| Shared client logic | `*.test.ts` beside the module in `libs/client/src` | `moon run client:test --force` |
| Electron and browser workflows | `e2e/<area>/`, or `apps/desktop/tests/<area>/` for Electron only | `moon run e2e:run --force` |
| Controls | Stories with play assertions in `libs/client/src` | `moon run desktop:test-storybook --force` |
| Planner, sign-off, titles, nightly notes, boundaries, budgets | `.github/quality/*.test.ts` | `moon run root:test-quality --force` |
| READMEs, skills, Moon and workflows | `.github/quality/repository/*.test.ts` | `moon run root:test-repository --force` |

To run one Node test, use `node --test --test-name-pattern="<name>" <path>`. See [test ownership](../../../AGENTS.md#test-ownership) before adding or moving a file. Build in the worktree’s own `target/` and use a temporary profile in [its temporary folder](../../../DEVELOPMENT.md#clean-up-a-worktree). For managed projects, [check the temporary directory](../../../libs/testing/README.md#managed-projects) before starting the server. Never stop the user's running server.

After adding a project, identify its initial thread by workspace. A new viewer can open a more recent conversation in another folder. Pairing that thread with the first folder once triggered a stale worktree refusal. In the [worktree tests](../../../apps/server/tests/integration/projects/worktrees.test.ts), open the linked folder last, select the original project and read its checkout list before and after removing the linked project.

Git can report a clean checkout while an index flag hides an edit. Check the whole index before reporting a clean result. In the [settlement test](../../../apps/server/tests/integration/projects/worktrees.test.ts), set `assume-unchanged` or `skip-worktree` after a clean review, edit the tracked file and verify that status is empty. The next review must report unknown local changes and reject the earlier confirmation.

In [message search](../../../apps/server/tests/integration/conversations/message-search.test.ts), a selection reply arrived before the viewer update. Waiting for any thread other than the parent then accepted the original empty thread. Wait for the viewer to select the parent before continuing and check the child's parent ID and draft from a second viewer.

For steering, wait for a running update at the viewer before asserting that an unsupported adapter has no control. A prompt log alone can pass before negotiation finishes. Send idle and the steering reply together in both orders. Verify the adapter saw exactly one prompt and that only an injection confirmed before idle survives restart.

When a scripted adapter shares a request log across restarts, wait for both `session/cancel` in the log and the viewer's ready state after Stop. An acknowledged Stop once left the previous test's cancellation in the next turn's request sequence. Check the exact sequence even when the adapter is slow to record cancellation.

For idle reconnects, a resume reply alone once let a prompt run under a changed approval mode. In the [prediction tests](../../../apps/server/tests/integration/conversations/predictions.test.ts), hold the adapter’s settings update until the next request. Check that live confirmation precedes the prompt, a mismatch leaves the exact message paused even if the mode changes back, and a retry uses the original settings.

After a successful reconnect or retry, wait for the viewer to receive the new answer and return to Ready before disconnecting. The adapter once logged a prompt while the turn was still busy, so teardown left the agent connected and the next test could not replace it. Delay the scripted reply after logging the prompt and run the model-only and effort-reset cases together to check the ordering.

A staged conflict once passed the merge readiness check because staging cleared Git's unmerged entries. In the [workspace tests](../../../apps/server/tests/integration/workspace/workspace.test.ts), stage the markers, fix only the working copy and check the warning still names the staged file. Change the index after confirmation and reject the stale approval. The `merge` mutation removes the server check. Compare both the index and working files with Git's automatic result before offering Abort, including when a hook stops the merge.

For Git review and recovery, exercise a real conflict from two viewers. Change a staged resolution or a hidden index flag after review and prove the old action cannot discard it. Change an entry beyond the first buffer of a large index. Sampling only the beginning can miss a later entry. For hook failures, put the useful diagnostic after long output and check both the visible tail and masked credentials.

Grouping all root files together once pushed an early folder outside the visible rows in Changes. Keep root files on both sides of a folder in the [large list journey](../../../e2e/conversations/workspace-disk.spec.ts). Check the filename before scrolling, then filter and stage from the keyboard. Verify that **Next unread** follows the same folder order in the [review tests](../../../libs/client/src/workspace/diffProgress.test.ts).

## 2. Run the gates

For model scores, compare both the ID and the visible version. An unlisted version once inherited a score from a conflicting ID, and a qualified alias could borrow a score from its label. A malformed table row could also replace the last usable scores. Run the `scores` mutations to check each failure against the [catalog tests](../../../libs/client/src/chat/codingScores.test.ts).

Run the focused tests from the table above, then push. GitHub Actions runs the full stages on the PR. [Before merging](../../../AGENTS.md#before-merging) lists the checks to require and the few reasons to run a full stage locally.

For those cases, install the prerequisites in [run the checks](../../../DEVELOPMENT.md#run-the-checks) once. Then run this from the repository root on a clean commit that includes the fetched `main`. If the branch is behind, merge on a detached HEAD and [leave the pushed branch alone](../../../AGENTS.md#before-merging):

```sh
git fetch origin main
moon run root:check-affected
```

This runs the checks CI would select for the committed diff, one at a time. Run `moon run root:check` for the full suite, including both site performance checks. To repeat one stage, run `moon run root:verify --force`, `moon run root:coverage --force` or `moon run root:mutations --force -- affected`.

- `affected` prints `Mutation suites:` with the selection. A dirty tree, missing history or a branch behind `main` selects every case. That is intended. Commit, or merge on a detached HEAD, and rerun rather than passing suite names by hand.
- Use `moon run root:mutations --force` when you are unsure what the diff reaches.
- After running stages separately, run `moon run docs:performance --force` or `moon run website:performance --force` for each affected site.
- These local commands do not check the commits' [sign-off](../../../CONTRIBUTING.md#sign-off). `root:test-quality` tests that check's logic. CI runs it against the PR's own commits and exempts Dependabot commits only in Dependabot's own PR, so merge those PRs directly.
- The [title check](../../../.github/quality/title.ts) has its own workflow. An `edited` trigger in Quality would cancel the full run on every description edit. Give any check of PR text its own workflow. Pass the text through `env` and never print it, because a runner acts on output lines that start with `::`. The runner still shows `env` values in the public log, so this does not keep them private.
- Run `moon run root:clean` when the PR has merged or you hand the work back. Keep the output between runs because a clean build costs far more. When changing [the command](../../../.github/quality/clean.ts), run its tests on Windows too. Windows moves a folder that holds a running program and refuses one with an open file, so a trial move alone misses a running server.
- Keep mutation source copies under the marked temporary folder. A killed Node test used to leave copies inside the package. Link the package dependencies into the copy and run the [cleanup tests](../../../.github/quality/clean.test.ts) to verify the location and dependency lookup. Apply the same link and Git checks to recovered output as to fresh output. A linked cache once exposed another checkout's files to cleanup.
- Pass `--force` when you run a stage directly. For a [resumed run](../../../DEVELOPMENT.md#resuming-checks), verify the planned targets and distinguish executed checks from restored results. Never reuse integration, performance, screenshot, coverage or mutation results.
- Declare the module type in CLI fixtures with extensionless Node scripts. The Moon stub inherited an ES module parent and failed on `require` before recording any arguments. Run the CLI test in `check.test.ts` and check the recorded calls with and without `--force`.

## 3. Read a failure

A workflow restart once showed the desktop composer before the browser host published its address. Open a second viewer with [openBrowserViewer](../../../e2e/fixtures/scripted-workspace.ts). Wait for the browser descriptor to match the current API process and port before navigating. In the [workflow editor tests](../../../e2e/workflows/workflow-editor.spec.ts), reopen the saved run in the browser after restarting the desktop.

Use [runShellCommand](../../../e2e/fixtures/desktop.ts) for interactive shell commands in Playwright. The paired paste test timed out with a blank xterm before any input. A slow PSReadLine module on an inherited path reproduced the stall. Keep the [test environment](../../../e2e/playwright.config.ts) free of inherited PowerShell module paths and check mixed-case names in [launch settings](../../../e2e/fixtures/launch-settings.test.ts). Wait for visible shell output, then assert the program's own response before testing paste or reconnect. Keep login and project commands on their own readiness checks. A shell can append its title as soon as a tab opens. Match the tab number and check its selected state unless the test sets the title itself.

| Signal | Where to look | Usual cause |
| --- | --- | --- |
| `plan` job ran the full suite | `Full suite:` line in its log | Deletion, move, shared config, protocol change or an input Moon cannot place |
| `verify` group failed | The Moon task name in the log | Rerun that task alone with `--force` |
| `coverage` failed | `coverage/rust.json`, `coverage/node.lcov`, `coverage/ui/` | New code without a test, or a protected module below its floor |
| On Windows, the scoped library baseline in `context-unifier.test.ts` always fails with “Contexts changed” | A long temporary folder path. The same build failed at 109 characters and passed at 42 | Point `TEMP`, `TMP` and `TMPDIR` at a short, task-owned folder and run the test alone before looking for a product change |
| A mutation baseline cannot import a package in CI | The owning workspace lacks a dependency in the [filtered install](../../../.github/workflows/quality.yml) | A full local install can hide missing workspace links. In a clean checkout, use the exact `mutation-cases` frozen install, set `MOON_SKIP_INSTALL_DEPS=javascript` and run the affected suites. Keep the [workflow test](../../../.github/quality/repository/workflows.test.ts) in sync |
| `mutations` failed on a baseline | The error appears before `Baseline passed for <file>` or `<label> baseline passed` | The test itself is broken or flaky. Fix it first |
| `mutations` failed on a mutant | The error appears after the baseline line, with no `Detected …` line | The assertion does not observe the operation, or a different assertion failed. Strengthen or target it. When an assertion inside `t.waitFor` never passes, Node reports only `waitFor() timed out`, without its message or `ERR_ASSERTION`. Wait for a result that arrives either way, then assert outside. See `settle` in [workflow actions](../../../apps/server/tests/integration/workflows/workflow-actions.test.ts) |
| `Update mutation target for <file>` | The source no longer contains the `from` text exactly once | Retarget the same operation. Moving the plan version check into a match changed rejection to a validity test. Force the current plan comparison to succeed and run `moon run root:mutations --force -- diff-comments` to verify that the stale quote assertion catches it. |
| Mobile site score near 0.70 with a 10 s unattributed task | A Lighthouse trace saved with `--save-assets` | A long `GPUTask` with almost no CPU time suggests a graphics-path stall. Follow [site performance](../../../DEVELOPMENT.md#site-performance) to compare the target branch before blaming the diff |
| Mobile blocking time fails on a hosted runner although the page did not change | The blocking time and timestamp of each report in the `lighthouse` artifact. The error lists the values sorted | Of 40 hosted measurements over the limit, 38 were the first page load on a fresh runner. The check now loads the page once before measuring. Keep that pass and the three measured runs. If a later run is slow too, look for a page change |
| A Node test passes alone and times out after others in its file | The time from restart to the first connected view | On restart the server reads every saved checkout with Git. The [worktree suite](../../../apps/server/tests/integration/projects/worktrees.test.ts) had saved about 30 projects by then. Reading them took up to a third of the one-second wait on a fast computer, which likely caused a hosted timeout. Give a test that waits for work on each checkout its own profile. Do not raise the wait |
| Typed text lands in the message box instead of a dialog | The failure snapshot shows the text in the wrong field | A closing menu returned focus on a timer after the next dialog had opened. Pass `onCloseAutoFocus` through [`preserveNewFocus`](../../../libs/client/src/app/focusPrompt.ts). Dispatch both keys in one page call to reproduce it, as [the reference journey](../../../e2e/conversations/references.spec.ts) does |
| A story fails on a detached element after a UI dependency update | A trace of the story's clicks and DOM changes | Effect timing changed and play held the old node. Query the element again instead of keeping it. The shared Storybook preview runs mount effects before play. Do not add sleeps |
| A GitHub description moves after the story finishes or a reply detaches during text selection | Delay the Answer module and run Draft Pull, Review Merge, Linked Issue and the [desktop text menu test](../../../apps/desktop/tests/window/text-menu.spec.ts) | The loading text and rendered paragraph can contain identical words. [Wait for the rendered paragraph](../../../libs/client/src/workspace/Github.stories.tsx) before comparing images or selecting text. |
| A built story passes but its interaction test fails | The story ID in [story-states.test.ts](../../../apps/desktop/tests/story-states.test.ts) | The plan story gained comment checks while its test still supplied only the heading and step count. Update the complete call sequence and test omissions when changing required interactions. Run both `desktop:test` and `desktop:test-storybook` with Moon. |
| A test passes locally and times out on a hosted runner | The step that waited, its limit and the `verify-e2e-*-failures` artifact | Node’s `t.waitFor` gives up after one second, which is too short for an agent to start. A reply’s text can also arrive before its turn ends, and a saved draft can move a sidebar row from under the pointer. Wait for the state the next step needs. To reproduce the race, delay the scripted agent’s end of turn. The runner’s 1024-pixel display also hides the thread list beside an open panel, and Markdown drops a backslash from paths such as `D:\a\_temp`. Reproduce those with `setViewportSize` and a temporary folder that starts with an underscore |
| A queued workflow action is missing | The second viewer’s latest jobs patch in [workflow actions](../../../apps/server/tests/integration/workflows/workflow-actions.test.ts) | The scheduler sleeps for one second between passes. The default wait expired before the step was saved and enqueued. Allow time for the next pass and check the workflow IDs, labels and running states before cancellation and restart. Reproduce by briefly holding a write transaction on the disposable database after starting the second workflow. |
| Handoff finds a busy parent after cancelling a child | The parent’s completion notice and latest chat in [agent tools](../../../apps/server/tests/integration/agents/agent-tools.test.ts) | The child can stop before the parent processes its notice. Delay the scripted cancellation and the parent’s reply to reproduce it. Wait for the matching completion ID and `canHandoff` before reading the result and handing off. |
| Visual diff | `apps/desktop/test-results/visuals/` | Check the host’s [reference set](../../../DEVELOPMENT.md#coverage-and-regression-checks) and verify the same story in normal and coverage builds. Never copy another platform’s image or update in CI |

Never lower a threshold, skip a selected check, loosen an assertion, add an exclusion or delete a test to get green. If a check is wrong, fix the check in its own commit with a test that shows why.

The draft mutation once failed before running its baseline because a separate lookup test in the same file imported a missing transcript module. Node loads the entire file before filtering test names. Keep independent tests beside their modules. For a required runtime import, include it in the mutation's `imports`, the planner and Moon inputs. Run the affected mutation suite after moving a test and verify both the baseline and the intended failure.

When a delegated model was unavailable, the failed thread survived even though the agent had advertised its choices. In the [delegation tests](../../../apps/server/tests/integration/agents/delegation.test.ts), verify the task count and adapter requests. Check an unknown ID, a current value missing from the choices and a failed preview. An agent without preview support still has to confirm the exact selection before the prompt.

A diagram can look connected until someone moves a box. Check both ends of the saved bindings and an invalid final shape in the [tool tests](../../../apps/server/tests/integration/agents/agent-tools.test.ts). Drag a labelled box in the [editor](../../../e2e/conversations/whiteboard.spec.ts), save and read back the label and arrow positions. A shape count alone misses detached labels and connectors.

## 4. Add a mutation case

Add one when the change protects a critical operation: a write, a permission, an ordering or a privacy rule. Pick the helper in [`run-mutations.ts`](../../../.github/quality/run-mutations.ts) that matches where the assertion lives.

| Helper | Mutates | Runs |
| --- | --- | --- |
| `exerciseNodeMutation` | A TypeScript module | One named Node test in a disposable copy |
| `exercise` (Rust block) | Server source | One exact Rust test. Use the default `websocket` target or pass `["--lib"]` for event ordering that a scripted peer cannot control. Pair the latter with a real caller test. |
| `exerciseClientMutation` | Server source | One Node integration suite against a rebuilt server |

Register client mutations with `exerciseClientMutation`. Each worker builds one pristine server in its own locked target and copies it before editing any client mutation target. Keep a single writer per target and per source copy. Cargo can share intermediate artifacts across targets through `build.build-dir`. Pin both directories to the locked target for cleanup, tests and builds. Run `moon run root:test-mutation-cache --force` to check a conflicting build directory. Compare baseline and detection lines with multiplicity because the workers can finish out of order. Only the baseline using that copy can overlap compilation. Run the mutant after both succeed and wait for Cargo before releasing the target lock even if the baseline fails. Check ordering and both failure paths with `node --test .github/quality/mutation-target.test.ts`. Compare the selected suites and detection lines on the same source when changing this runner. The Rust cache action disables incremental compilation, which made every mutant pay for a full recompilation. Set `CARGO_INCREMENTAL=1` on the mutation step only. Benchmark both settings with warm dependencies and new copies. Cleaning by package left incremental files from the server build script. Clear the locked target's debug incremental directory before each new workspace. The mutation cache test checks this cleanup, refuses a linked directory and exercises the binaries in the new location.

1. Choose a `from` string that appears exactly once and removes the operation, not its syntax. The mutant must compile.
2. Give the assertion a unique message and pass it as `message`, `messages` or the `failure` argument, so only the intended assertion counts. A timeout, compile error or unrelated failure is not a kill.
   For Rust `exercise` cases, use `assert_eq!` with the expected value and that message. A delegated permission test once panicked at `expect_err` when the guard was removed. The runner requires the equality diagnostic too. Compare the optional error directly so an unexpected success reaches the assertion.
3. Register the suite. When splitting a suite across files, keep the same suite name, select every file and shared helper in the planner, and set the mutation’s `spec` to the exact file containing the test. Node counts a nonmatching file as a passing subtest. Compare the full list of names and run every mutation in that suite. Map each protected source and test to it in the `inputs` map of [`mutations.ts`](../../../.github/quality/mutations.ts). Add a new suite to the shard that finishes first in recent hosted runs, since the slowest one holds up every PR, and a Node integration suite to `integrationSuites`. Add the files to the `mutations` task inputs in the [root `moon.yml`](../../../moon.yml).
4. Prove it. Run `moon run root:mutations --force -- <suite>`. Expect a baseline line, then `Detected omitted operation in <file>` or `Detected missing <label>`. Then revert the fix in a scratch copy and confirm the test fails with your message.
5. Add the case to the `mutations` row in the [development guide](../../../DEVELOPMENT.md#coverage-and-regression-checks) and run `moon run root:test-quality root:typecheck --force`. Node removes types without checking them, so a case with a wrong `spec` type once passed locally and failed the hosted `verify-static` job.

For remote execution, use two separate Git clones. Send a multibyte title and task at the character limits through the socket. Counting bytes rejected valid tasks. Paste an emoji at the limit through the real dialog too. Native input limits count UTF-16 units and can silently shorten a valid request. Check the answer separately because its byte cap must preserve complete characters. The destination must lack the requested commit and reject an incompatible OS before it creates a branch. Check the destination worktree and both original checkouts. A task receipt alone cannot distinguish a real fetch from running in a shared folder. Try a nested source and conflicting branch names on the idle worker. Git rejects both an existing branch and a name that would turn a branch into a directory. Check both directions before ranking workers. Include mixed-case names on a worker with Git's `core.ignorecase` enabled and verify a similarly named sibling is still usable. On macOS, Git can precompose a decomposed accent before creating a branch. Comparing the requested spelling missed a prefix conflict and left a checkout behind on registration failure. Force a thread insert to fail, compare the full checkout and branch lists, then launch again and compare the receipt with Git. With `core.precomposeunicode=false`, APFS still treated equivalent names as a conflict and the scheduler chose a worker that could not create the branch. Compare canonical names on macOS independently of the spelling used for creation and rollback. Test exact matches, both prefix directions and an available sibling with precomposition off. Lowercasing missed case-insensitive conflicts involving sharp S and Greek final sigma. Check Unicode case folding in both prefix directions. Give the Unicode cases a separate parent so the eight-task limit cannot depend on when earlier tasks finish. Check the worker's busy count after a scheduled foreground reply while a child is still running. Counting only foreground turns made the scheduler prefer a busy worker. Count pending tasks across workers and check the limit again after restarting the source. Revoke the link while a completion notice waits for an idle parent and verify no automatic prompt arrives.

For remote completion notices, keep the scripted parent busy in one turn from launch until the watcher releases that task's reservation. Separate launch and read turns once let an idle parent receive a valid notice before the read. Read the completed result before ending the turn, then check that no notice arrives after the parent becomes idle. The hosts mutation removes the pending-result check to prove that a duplicate notice fails the test.

A view that supports deletion can read records from the bin for recovery. Test assistant access by saving a live ID, deleting the row, then reading that exact ID through the same view. Checking the list alone misses direct lookups. The `app-storage` mutation removes the active-record check in [app queries](../../../apps/server/src/mcp/apps/query.rs).

Send duplicate definition keys as raw JSON in the [scripted app request](../../../apps/server/src/mcp/apps/tests.rs). Decoding the proposal into a JSON value before validation silently kept the last key. Check that both preview and proposal reject it, then stage a valid draft in the same request. Looking up access before awaiting the body once let a delayed upload outlive the session. Revoke access as the body arrives and check for HTTP 401 and no workspace event.

For [builder proposals](../../../apps/server/src/mcp/apps/tests/builder.rs), reveal a hidden field and check both the draft and its checkpoints before answering. The `app-storage` mutation skips the review in the writer. Check recovery of the oldest retained draft at the history limit, since pruning before reading it can lose the requested revision.

For [app chat](../../../apps/server/tests/integration/workspace/app-chat.test.ts), ask about a selection and send a follow-up. Clearing the selection on acknowledgement once widened the next write to the whole app. Check the selected IDs and the untouched rows, including when Full Auto receives a mixed batch. The `app-storage` mutation removes the selection check. Stop can only cancel a working request. Transition to saving before awaiting storage. A definition lookup once queued Stop behind a blocked writer until the save timed out. Hold a SQLite write lock, observe the next app revision from another viewer, reject Stop by live turn ID and check for one saved exchange after unlocking. In the [workspace journey](../../../e2e/conversations/apps.spec.ts), check approval visibility after narrowing the pane and that editing the message resets one-time access.

For [app writes](../../../apps/server/src/mcp/apps/tests/writes.rs), pair an automatic create with an edit requiring approval. Read the stored rows before answering. Checking only the preview would miss a partial commit. The `app-storage` mutation bypasses mandatory review. Also change settings away and back before approving, then check that the old request fails. A queued write once outlived shutdown because only the waiting caller checked the signal. Hold the storage worker, signal shutdown before or after the transaction without polling the caller, then check both the rows and the reported outcome.

## 5. Change what CI selects

Run `moon run root:plan` to inspect the local selection. Separate Moon runs repeated protocol generation for compatible groups. Keep those targets in one graph and give each shard, scoped coverage report and mutation selection its own passthrough arguments. Check both paths in [check.test.ts](../../../.github/quality/check.test.ts).

- Declare every file a task reads in its Moon `inputs`, including fixtures, guides and skills it parses. Follow the [Tuki Moon skill](../tuki-moon/SKILL.md#check-the-graph-and-the-result) to check the resolved task.
- Edit [`plan.ts`](../../../.github/quality/plan.ts) only for paths Moon cannot express. Add a case to `plan.test.ts` that builds a real Git diff for the new path and asserts the selected jobs. Include a path that must still select the full suite.
- A docs capture edit once selected every mutation because the planner did not recognize the script. Only list audited scripts and policies in `plan.ts`. Check the required Moon edges, both sites for `check-preview.ts`, and a mixed diff with a protected operation in `plan.test.ts`. Keep runtime variables out of the file query and in the execution hash.
- Shared configuration, protocol changes and unknown inputs must keep selecting everything. A narrower plan needs a test that proves what it can no longer affect.
- Limit reuse to deterministic builds, static checks and the documented output-free unit suites. Exercise a failed task, a small committed fix, missing outputs, changed runtime and force with `node --test .github/quality/check.test.ts`. Prove that independent work is restored while affected dependents run. Check the two Playwright project lists against all shards by name.
- A failed worker cancels its own run, so GitHub can report that job as cancelled. Look for a step with the conclusion `failure` before calling a cancelled run superseded or a test stable.
- When raising a worker count, keep timed checks in their own serial group. Repeat the check on several hosted runners, count every failure and compare the test names with the serial run. A faster local run says nothing about four hosted CPUs.
- Keep Quality concurrency scoped to the event and ref. Superseded runs once queued three `always()` gates after the workers stopped. Verify cancellation alone skips the gates and a failed dependency still reaches its gate. Check the worker and gate conditions in `repository/workflows.test.ts` and compare the jobs of consecutive runs on one PR.

## 6. Record the evidence

Fill the **Verification** and **Coverage and failure cases** sections of the [PR template](../../../.github/pull_request_template.md):

- The tested revision, the commands and their results, and the printed mutation suites or the reason for a skip.
- The regression and the assertion that catches it, with a short, sanitized excerpt of the assertion that failed before the fix. Keep raw logs out of the PR.
- Scripted and real-provider evidence, labelled separately. Skipped checks and residual risk.
- If `main` moved, the commit you compared with, the combined tree and the focused tests you ran on it. Say why the hosted run still applies or link the run on the integrated head. Routine merges of `main` once cancelled 15 runs and discarded 1,351 runner minutes of finished jobs. See [before merging](../../../AGENTS.md#before-merging).

Then complete the [project context review](../../../AGENTS.md#project-context-review).

## Nightly upgrades

Electron's Linux relauncher set `NoNewPrivs`, so FUSE could not mount the verified replacement. Start the AppImage directly after server shutdown and lock release. Run the [restart tests](../../../apps/desktop/src/main/updates.test.ts) and test the packaged source build against a newer signed release. Check that a new window opens on its own with the expected version and saved draft. Matching bytes on disk alone missed this failure.

Keep the signing key in the `nightly-signing` environment on the publish job. A release once received an empty key because Quality omitted the [named secret mapping](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows). Pass only `TUKI_UPDATE_SIGNING_KEY` and require it in `workflow_call`. The [workflow test](../../../.github/quality/repository/workflows.test.ts) checks both sides. After merging, dispatch Quality on main and verify the published `nightly.json` with the desktop's public key.

The Windows installer refuses to replace a running app. Starting it while Electron is releasing the server can race that guard. Keep the bounded wait for updates, never terminate another profile, and check the [two-build upgrade](../../../apps/desktop/README.md#nightly-updates) on a disposable machine. Run the [publication tests](../../../.github/quality/nightly.test.ts) and [verification tests](../../../apps/desktop/src/main/nightly.test.ts) with temporary keys. No PR or package test needs the release key.

An agent can report ready while a command or child keeps running. Check the background flag on unselected threads and its removal in [thread actions](../../../apps/server/tests/integration/conversations/thread-actions.test.ts). A separate server can take over during reconnect. Check ownership again before replacing the application and test the [desktop restart](../../../apps/desktop/src/main/updates.test.ts) after a takeover. Use the packager's cache directory so the installer and downloader agree where to find the previous version. The hosted installer test checks the cached executable.

## 7. Keep the guardrails current

Do this whenever a fix, review or failure exposes an anti-pattern: an assertion on an acknowledgement, a duplicated conversion, a silent fallback, a missing Moon input, a flaky wait or a test that passes when the operation is removed. Do it in the same PR without waiting to be asked.

1. Search the tree for other instances of the pattern. Fix them, or list the remaining ones in the PR with the risk.
2. Add the narrowest guard that fails if the pattern returns, and show it failing on the old code:
   - a lint or type rule for a syntactic pattern
   - an assertion under `.github/quality/repository/` for repository, Moon, docs or guidance rules
   - a regression test in the flow's suite for behaviour
   - a mutation case (section 4) for a critical operation that tests could miss
   - a planner case in `plan.test.ts` for a selection gap
3. Record the rule where future contributors will look. Put a quality procedure here, a repository-wide rule in AGENTS.md or a local constraint in the package README. Name the failure, the rule and the guard that enforces it. Correct outdated advice in place.
4. Mention the new guard in the PR's project context review.

### Webhook delivery and browser access

Signed events once vanished during approval because starting a second run failed. In the [workflow tests](../../../apps/server/tests/integration/workflows/workflows.test.ts), send distinct IDs during a gate and restart, check the order and duplicate replies, then fill the queue. Verify a refused ID succeeds after a place opens. The queue mutation changes the boundary by one. When testing native key rotation, use a disposable profile, keep traces off, never print the key and delete the workflow afterward to retire its credential.

Expiry and revocation once shared the same message. Check the original browser deadline against the device list and after reconnect. Shorten only a disposable browser grant and reconnect before timing out, since a live socket retains the deadline it authenticated with.

The server tests covered the new expiry field while the [CLI pairing journey](../../../apps/cli/tests/journey.ts) still expected the old WebSocket grant. Run `moon run cli:test-startup` when changing browser grants. The extracted CLI runs the same journey. Compare the exact grant with both forms of `devices list`, including the printed deadline. The [phone browser journey](../../../e2e/pairing/phone.spec.ts) once expected empty storage after pairing. Check that only the exact server deadline is stored for offline expiry, the cookie stays inaccessible to scripts and expiry or revocation clears the deadline.

### Editing workflows

A run advances from the current workflow definition. Editing it while a gate waits would change what approval starts. In the [workflow tests](../../../apps/server/tests/integration/workflows/workflows.test.ts), hold a gate, try a second viewer’s stale revision, then edit an idle workflow and restart. Check the paused trigger and the actual model at the child agent. The workflow mutations remove each of those effects. Retain earlier step labels when an edit reuses a step ID.

Check both kinds of waiting in the [capacity tests](../../../apps/server/tests/integration/workflows/capacity.test.ts). A run queued for a free place already owns its definition. Reject an edit from another viewer and check the original queue time. A schedule waiting for a missing agent has no run yet. Change agents and check that the edited trigger stays paused after restart.

### Imports in isolated mutation tests

A new Home import once broke the whiteboard baseline because the isolated test copied only part of the client. When a copied module gains a runtime import, follow its dependencies through the next imports. Update the copy list, mutation selection and Moon inputs together. Check selection with a real diff in the [planner tests](../../../.github/quality/plan.test.ts) and run `moon run root:mutations --force -- whiteboard` to verify the baseline and each detection.

### Browser startup and scheduled history

A browser that exited during launch once left the viewer waiting for a port file. In the [launch tests](../../../apps/server/src/browser/chromium.rs), check early exit separately from a timeout. Use a private marker in simulated loader output and check that only known libraries and installation steps reach the viewer. Check download status on a cold install and its absence on cache reuse.

A single schedule once occupied several of Home’s eight slots. Apply the limit after grouping. Check the [recent list](../../../libs/client/src/model/home.test.ts) with more than eight threads, then open an older run through the shared client and check its thread ID.

### Sidebar project actions

Overlapping hidden buttons once sent a click on **Linked resources** to **New thread**. Expanding the whole folder button also put its center under the project menu on hover. Expand only the idle label. In the [navigation story](../../../libs/client/src/app/Navigation.stories.tsx), check the label width and button positions before and after focus. Keep the first click from outside the row in the [resources journey](../../../e2e/conversations/resources.spec.ts). Check folding and right-click in the [desktop thread tests](../../../apps/desktop/tests/conversations/threads.spec.ts).

### Linked hosts at startup

The settings panel and the CLI show the same server error. A search for the start of the old message missed a [restart test](../../../apps/server/tests/integration/pairing/hosts.test.ts) that matched its ending. Run `moon run cli:test-startup server:integration-pairing` when changing this guidance. Check that saved links stay hidden after restart and the error names `TUKI_LINKED_HOSTS=1`. In the [CLI journey](../../../apps/cli/tests/journey.ts), check the exit status and JSON error with linking off by default and with `--local` overriding the setting.

### No Project on desktop and in the CLI

Filtering scratch folders in the shared project reply once removed the active folder from the desktop list. Check both callers. The [CLI journey](../../../apps/cli/tests/journey.ts) lists zero projects before adding a folder and one afterwards. The [desktop startup tests](../../../apps/desktop/tests/packaged-startup.test.ts) keep the scratch root in the list on first launch and after reopening a chat, even when the original project is offline. Run `moon run cli:test-startup desktop:test-startup` together.

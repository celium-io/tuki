---
name: tuki-moon
description: Change or review Tuki's Moon tasks, startup commands, build dependencies, inputs, caching and affected CI checks.
---

# Tuki Moon tasks

## Choose the layer

Use the [Moon layer](https://moonrepo.dev/docs/config/project#layer) that describes the result. Classifying every development dependency as a tool hides the difference between running a suite and exporting helpers.

- `apps/*` use `application`, including the CLI that users install and the two published sites.
- `libs/*` use `library`, including the private test helpers. Keep `@tuki/testing` in development dependencies.
- `e2e` uses `automation` to drive several applications. The root uses `tool` for repository commands.

Run `moon query projects` and check the resolved layers and dependencies. Keep [layer enforcement](https://moonrepo.dev/docs/config/workspace#enforcelayerrelationships) enabled. Moon rejects an application dependency within the same stack but can allow it across stacks or through build prerequisites. It also cannot see a relative source import. Run `node --test .github/quality/boundaries.test.ts` to verify both checks. New tasks must be independent by default. Allow only named startup, packaging and integration entry points. In the fixture, `web:integration` can require `server:build`. A build that depends on that integration task must still fail. Test a new task name too.

## Choose the owner

Find the caller in the project's `moon.yml` and inspect the resolved task with `moon task <project>:<task> --json`. Use `deps` for prerequisites, `command` for the program that does the work and `preset: server` for a long-running process. Check the [Moon task examples](https://moonrepo.dev/docs/cheat-sheet) when adding a dependency.

[Web startup](../../../apps/web/moon.yml) runs `node start.ts` after `web:build` and `server:build`. The web host starts the standalone executable and waits for its ready event. It serves the page and forwards only the intended requests. A task starting does not guarantee a usable API. Keep both builds independent. Rust serves no application files. Electron starts a separate host only when its bundle is available.

Check toolchains when a command crosses language boundaries. Moon infers Rust for Cargo. Declare Node alongside Rust here because the [server build](../../../apps/server/build.rs) calls Node to prepare the browser script. A system installation can hide a missing toolchain.

## Check the graph and the result

Run targets that share `protocol:gen` in one Moon invocation or let the first run finish before starting another in that checkout. Generation rewrites the bindings in place. Concurrent type checks can read a partial file and two writers can duplicate declarations. After an unchanged protocol build, check `git diff --exit-code -- libs/protocol/bindings`.

1. Inspect the resolved command, dependencies, inputs and cache settings. Include shared files, generated bindings and configuration read by the task. A dependency orders work but can leave an input change invisible to the cache. Follow the [cache rules](../../../AGENTS.md#keep-changes-simple).
2. The original repository test mixed unrelated checks and its path was repeated in the test and coverage commands. Keep suites under `.github/quality/repository/` and use the same test glob in both runners. A top-level `*.ts` input misses nested helpers. Extracting test support into an unrecognized file also triggers nightly packages. Verify that a helper-only diff skips packaging and an unknown neighbor still selects it. Check the recursive inputs for format, lint, typecheck and coverage. Run `moon run root:test-repository --force` and compare the discovered names after a move.
3. For startup changes, check `moon task web:start --json` and `moon task cli:start --json` and run `node --test .github/quality/repository/moon.test.ts` from the repository root. Run `node --test .github/quality/boundaries.test.ts` too. Check the build graph, package exports and imports. The API must run without web assets and each shell must build without a sibling application. Use `moon run desktop:test-startup web:test-startup cli:test-startup web:integration` for the combined tests.
4. Follow the [web test setup](../../../apps/web/README.md#rules-and-pitfalls) to isolate the profile, workspace and build. Run `moon run web:start` twice with the same profile. The second invocation should print the same private link and exit. The first should keep serving until stopped. Repeat with [desktop running first](../../../DEVELOPMENT.md#set-up) and verify that quitting desktop stops the server. Keep the link out of logs and review evidence. Check that the API has no page, the page opens on its own port, both phone clients can connect and the paired browser can only reach paired routes. With no web assets, desktop must still start. Check the same cases in the [startup tests](../../../apps/web/tests/launcher.test.ts).
5. For CLI setup, check that a new profile selects the registered agent and an existing profile keeps its interrupted work and due schedules untouched. Run `moon run cli:test-package --force` to repeat the host journey from an extracted ZIP. A build alone cannot check that the supervisor keeps the child processes running.
6. When task selection changes, test a real Git diff in [the planner tests](../../../.github/quality/plan.test.ts) and run `moon run root:test-quality --force`. Cover both a dependent task and an unrelated change.

When moving tests, follow the [test guide](../../../e2e/README.md#move-a-suite). A relocated unit test can accidentally select every downstream build. Check the resolved test and build inputs separately. Exercise the planner with a real test-only change and a production change. Let Node expand recursive test globs. Set `shell: false` on direct Moon commands and quote the glob inside package scripts. Bash can expand `**` to a single directory level and silently omit tests.

Check integration ownership with `moon task server:integration-pairing --json`, `moon task web:integration --json` and `moon task mobile:integration --json`. All three need the server binary. Only the host test needs the web build. A change to the binary can mark every dependent task affected. Declare feature inputs in Moon and check [the planner](../../../.github/quality/plan.ts) against the complete Git diff before narrowing that selection. Run `node --test .github/quality/plan.test.ts` to check overlapping features, shared inputs and missing edges. Leave coverage complete when it measures the whole project.

Finish the [project context review](../../../AGENTS.md#project-context-review). Update the affected package README and its checks when a command or responsibility moves.

Submit full local verification, coverage, mutations and site checks to one serial Moon graph so common prerequisites execute once. Preserve normal and instrumented runs and every report gate. Keep affected shards explicit because their arguments differ. Benchmark small and warm affected runs too. Splitting lint and format into a second invocation can cost more than parallel workers save.

Moon 2.6's experimental CAS leaves `.moon/cache/outputs` empty. The [Quality workflow](../../../.github/workflows/quality.yml) saves and restores that directory. Before changing cache formats, verify that a clean runner can restore the saved outputs, change one input and confirm its build reruns. Compare restored files with a clean build from a different path and check that a deliberate test failure still fails. The [archive test](../../../.github/quality/repository/moon.test.ts) guards the current workflow.

For local quality checks, fetch the target and use `root:check-affected` for the CI planner or `root:check` for the full suite. Both [resume eligible tasks](../../../DEVELOPMENT.md#resuming-checks) using Moon input hashes. A forced failure can leave the old archive intact. Verify that the next local run executes the failed task and its dependent with the same inputs. Run the real linked-worktree and missing-output controls in `.github/quality/check.test.ts`. Keep the shared worktree CAS experiment off because it also transfers build outputs and replaces the archives CI uses. Keep heavy stages sequential. Do not force the whole graph merely to rerun uncached tests. Mutation Cargo artifacts belong to one worktree and require the exclusive lock in `.github/quality/mutation-target.ts`; source copies and profiles stay disposable. Retain third-party compilation only. Clear all Tuki packages before building each new source copy: cached workspace binaries can retain the deleted `CARGO_MANIFEST_DIR` and launch nonexistent fixtures. Run `root:test-mutation-cache` to check current paths, retained dependencies and the omitted-cleanup control. Test lock contention from another process and preserve fail-closed planning for dirty, behind-target and unknown changes.

Keep static checks with the package that owns the files. Root tooling checks cover repository automation. Keep reusable Node helpers in [testing](../../../libs/testing/README.md) and Playwright setup in [e2e](../../../e2e/README.md). Check the full list and both shards by name after a move. Confirm a fixture-only diff selects all of its consumers and a spec-only diff leaves unrelated builds out. When moving a Rust test under src, confirm its module is test-only and update the nightly installer selection list. Use a real diff to check that a test edit skips packaging while a production edit still selects it.

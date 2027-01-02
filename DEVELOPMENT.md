# Developing Tuki

This guide covers building Tuki from source, running its checks and finding your way around the code. Read [Contributing](CONTRIBUTING.md) for how changes are proposed and [AGENTS.md](AGENTS.md) for the project rules. People using Tuki read the [user guides](https://docs.tuki.run) instead.

## Set up

Install Git and a C toolchain for Rust: the Visual Studio Build Tools with the C++ workload on Windows, the Xcode Command Line Tools on macOS, or `build-essential` or its equivalent on Linux. Then install [rustup](https://rustup.rs) and [moon](https://moonrepo.dev/docs/install). Moon installs the pinned Node and pnpm versions. If you run Cargo directly, put Node.js 26 on `PATH` first. The server build uses it to strip types from the browser helper. Rustup reads `rust-toolchain.toml`.

If Moon 2.6.10 reports `Not authorized` for `ghcr.io/moonrepo`, its [plugins](https://github.com/titon/plugins) have moved. Set both registry namespaces in the terminal where you run Moon. No registry login is needed.

| Shell | Command |
| --- | --- |
| PowerShell | `$env:MOON_BUILTIN_REGISTRY_NAMESPACE = $env:PROTO_BUILTIN_REGISTRY_NAMESPACE = "titon"` |
| Bash or Zsh | `export MOON_BUILTIN_REGISTRY_NAMESPACE=titon PROTO_BUILTIN_REGISTRY_NAMESPACE=titon` |

Follow the [README](README.md#build-from-source) for the first frozen install. On Windows without PowerShell 7, Moon runs tasks through Windows PowerShell, which blocks pnpm’s scripts by default. Run `Set-ExecutionPolicy -Scope Process RemoteSigned -Force` in each new terminal before `moon run`. Moon installs dependencies as needed but skips automatic deduplication so startup preserves the tested versions. After starting and closing Tuki, run `git diff --exit-code -- pnpm-lock.yaml` to check that the lockfile stayed unchanged.

Create disposable profile and project directories in [the worktree’s temporary folder](#clean-up-a-worktree) before running tests. In each terminal, set `TUKI_DATA_DIR` and `TUKI_WORKSPACE` to their absolute paths. The browser upload check rejects files if it cannot resolve the profile directory. Leave `CARGO_TARGET_DIR` and `TUKI_SERVER_BIN` unset. Each worktree already builds and runs the server from its own `target/`. If you pass Electron `--user-data-dir`, use that same profile. Keep these overrides local to the test shell.

From the repository root, run

```sh
moon run desktop:start
```

To use the browser, run the following command from the repository root and open the loopback address printed in the terminal.

```sh
moon run web:start
```

Pair each browser from **Settings → Clients → Pair local browser** on desktop or run `tuki pair --local` for the same profile. Keep the one-use link private. The browser can edit files and use Git. Use desktop for terminals and agent administration.

To use both clients, start each command in a separate terminal with the same profile. The first process to start the server chooses its initial workspace and browser mode. For desktop hot reload use `moon run desktop:dev`.

| First command | What happens when another client connects |
| --- | --- |
| `moon run web:start` | Web starts the API and serves the pairing page. Keep its terminal open. Quitting Electron leaves the server running. |
| `moon run desktop:start` | Electron owns the server and starts a browser host if the web bundle exists. Quitting Electron stops its server. |
| `moon run server:start` | A standalone API runs without a browser page. Desktop and web can attach. Keep the server terminal open even if you close both clients. |

Whenever a browser host is already running, `moon run web:start` prints its link and exits. If only the API is running, the command serves the page until you stop it or that server exits. Stopping this separate web host leaves the API and its agents running.

Both clients start without any agents. In Electron, use **Settings → Providers & accounts** to [connect an agent](apps/docs/src/content/docs/agents/setup.mdx) for the shared profile. For a standalone source host, set `TUKI_CLAUDE_ADAPTER` or `TUKI_CODEX_ADAPTER` to the absolute path of a trusted ACP adapter’s JavaScript entry point before starting the server. The server runs it with Node.js. Packaged desktop ignores these overrides.

Desktop (installed or from source) and web start a fresh profile in **No Project**. Set `TUKI_WORKSPACE` to an existing folder before launch to start the first chat there. Desktop remembers the last saved conversation you selected. Each web window keeps its own selection. Open only projects you trust. The shell and Git run with your OS account, and a confirmed commit can run repository hooks and signing tools.

To build installers or publish nightly builds, see [Installers and nightly builds](apps/desktop/README.md#installers-and-nightly-builds).

### Connect a phone

[Set up phone access](apps/docs/src/content/docs/guides/phone.mdx) to continue a conversation, approve a request or review a Git diff. Your computer runs the agents and must stay awake. Pair only devices you trust to direct those agents.

Access is off by default. Set `TUKI_REMOTE_ORIGIN` to the exact private HTTPS origin and `TUKI_REMOTE_PORT` to a separate loopback port before starting the host. Forward only that port with a private HTTPS proxy that supports WebSockets, such as Tailscale Serve. Never forward the port in the desktop link.

For a phone browser, start web first or run `moon run web:build` before `moon run desktop:start`. The web host serves the phone page on the proxy’s port and passes paired requests to a separate restricted API listener. A server started without the web host can serve the native apps directly on that port. To add phone browser access in that case, restart with the web host.

Choose **Settings → Clients → Pair a phone** on desktop and scan the code. Closing the desktop window keeps a desktop-owned phone host in the tray when available. Choose **Quit** to stop it. To stop a server started by `web:start` or `server:start`, press **Ctrl+C** in its terminal.

Install the web app from your phone browser or [build the native apps](apps/mobile/README.md) locally with `moon run mobile:android` or `moon run mobile:ios`. These tasks produce matching Android phone and Wear OS debug APKs or an iOS Simulator app with the watchOS app and widgets. Follow the [paired watch checks](apps/mobile/README.md#check-a-paired-watch) on each platform. Native notifications require a separately configured [notification relay](apps/push-relay/README.md) and provider credentials.

### Run a headless host

With the isolated paths above, run `moon run cli:start`. Use the `tuki` binary in the debug output directory for `status` and other commands in another terminal. Use `moon run cli:test-startup` for a disposable pairing and restart test. For the [full CLI workflow](apps/docs/src/content/docs/guides/headless.mdx), build an archive with `moon run cli:test-package`. Keep service registration and update tests in a disposable account.

## Architecture and storage

Each app and library has its own README with its commands, layout and pitfalls: [CLI](apps/cli/README.md), [server](apps/server/README.md), [protocol](libs/protocol/README.md), [client](libs/client/README.md), [packaging](libs/packaging/README.md), [web](apps/web/README.md), [mobile](apps/mobile/README.md), [push relay](apps/push-relay/README.md), [desktop](apps/desktop/README.md), [docs](apps/docs/README.md) and [website](apps/website/README.md). The [Tuki README skill](.agents/skills/tuki-readme/SKILL.md) describes how to write and maintain them.

- `apps/server` accepts authenticated viewers on `/client` and keeps the ACP session running when a viewer reloads or disconnects. Reconnecting retrieves the latest state, including outstanding approvals. Restarting the server stops live processes. Tuki restores saved history and pauses pending messages for review.
- `apps/web` serves the browser app and forwards only the routes its clients need. It remembers the preferred local port in `web.port` so browser storage survives a restart. If that port is busy, `web.json` reports the temporary listener. A prompt link needs the current browser origin.
- `libs/client` provides the shared React views, viewer state, transport and platform interface. Shells use its public entry points. Check capabilities separately from the layout. Rust authorizes each command.
- `apps/mobile` bundles the shared phone view with Capacitor and handles native links, protected storage and notifications. `apps/desktop` owns Electron startup, profile import, agent update checks, native dialogs and tabs, agent detection, registry installation and sandboxed visuals.
- `libs/protocol` defines launch events, viewer handshakes, pairing, workspace changes, agent messages and browser commands. Run `moon run protocol:gen` after edits and include the generated types and constants with the change.
- Rust opens `tuki.sqlite3` under the profile directory and injects the `Storage` implementation at startup. The profile lock prevents multiple writers. SQLite holds projects, registry entries, account status and quota, preferences, threads, session IDs, messages, images, saved visuals, queues, drafts, usage and per-thread activity timing. Provider sign-in credentials stay with the provider. The database is local and unencrypted. Protect the profile, including the temporary `running.json` connection credentials.
- By default, Tuki keeps managed files under `~/.tuki/`. A custom profile set with `TUKI_DATA_DIR` or desktop's `--user-data-dir` uses `<profile>/managed/`. [Folder layout](apps/docs/src/content/docs/reference/configuration.mdx#where-tuki-stores-files) covers `scratch/<id>/`, `projects/<id>/files/`, `projects/<id>/context/`, `contexts/` and `worktrees/<project-id>/`. Each previously registered folder becomes a separate project without moving files. Deleting a thread leaves its files in place.
- Rust imports old project and agent files. Opening the previous Electron profile imports its IndexedDB history and preferences once. Original data remains in place. Web selection is window-local. A blank **New thread** leaves the previous desktop selection intact until the new thread is saved.
- `moon run server:run` runs the raw API. Set `TUKI_TOKEN` when supplying a profile or agent. `moon run server:start` uses `--standalone` to generate credentials or discover the existing profile owner. Both report JSON. `moon run web:start` builds the page and API independently, waits for the standalone launch event and prints the address once the page is available.

## Storybook

```sh
moon run client:storybook
```

Load assets that affect the first layout in the story's `beforeEach`. The terminal keeps the cell sizes it measures on open. Phone replies show plain text until the Markdown renderer loads. To check a cold start, delay the JetBrains Mono font and the Answer module by two seconds in separate fresh browser contexts against the built stories. Shell Exited should keep the same row spacing as a warm load. Conversation and Reconnecting should both find the bold reply.

Open [Storybook on port 6006](http://127.0.0.1:6006). Stories exercise the shared desktop, web and phone components with local fixtures. The manager and client share the Tuki theme tokens in [`tuki.css`](libs/client/src/themes/tuki.css). The icon, mark and native window image use the supplied artwork. Storybook uses a TypeScript 6 compatibility package for doc generation. The client type checker uses TypeScript 7.

Run `moon run client:build-storybook` for a static build in `libs/client/storybook-static`. The [docs screenshot tool](.agents/skills/tuki-docs/SKILL.md#show-a-control-when-words-arent-enough) reads that build. Run `moon run desktop:test-storybook` to build and test the stories in Electron. The coverage run builds a separate instrumented copy in `libs/client/storybook-coverage`.

### Cover a control

1. Walk through the shared UI, including private controls rendered by their parent. Identify the applicable default, loading, empty, error, disabled, success and confirmation states. Cover cancellation, retry and unavailable actions where they change the outcome. Reuse an existing story if it already shows that state. Rendering a new export only through its parent passes the built stories but fails the [component inventory](apps/desktop/tests/story-coverage.test.ts). Render each exported component directly in a story or set it as the story component. Run `moon run desktop:test` before capturing baselines.
2. Add a named story beside the component. Use fictional data and the real control. Hold a promise to show an in-progress operation and restore mocks, stores and platform hooks between stories. Import stylesheets in the order the app loads them. When a page's own styles load on demand, import the shared stylesheet before the component. Otherwise an unrelated chunk change can reverse equal rules and alter the story. Use `tags: ["phone"]` for a phone layout. The runner uses a 320 CSS pixel viewport for these stories.
3. Drive the action in `play`. Await a DOM or mock assertion from `storybook/test` on the visible result, enabled controls or exact request. Leave the state visible for accessibility and visual checks. For example, check that a disconnect disables both choices while pending. Show rejection with retry available in another story. Test the real host separately.
4. Register critical IDs and independently verify the final screen in the [built state checks](apps/desktop/tests/story-states.ts). Keep interactions in the story. Two calls to the same matcher can check different requests. If the screen loses a critical result, use [checked](libs/client/.storybook/preview.ts) with the assertion promise and the actual DOM value or mock arguments. See [Copy Reset](libs/client/src/chat/Message.stories.tsx) for feedback that disappears. Send only small fictional values. Test omission and a wrong payload in the [outcome tests](apps/desktop/tests/story-states.test.ts). The [inventory tests](apps/desktop/tests/story-coverage.test.ts) protect the catalog separately. When upgrading Storybook, verify that a mount alone still fails and the [runner](apps/desktop/tests/stories.ts) waits for successful play.
5. Run `moon run desktop:test-storybook` and `moon run desktop:coverage-ui`. Inspect [baseline changes](#visual-baselines), including dialogs and narrow layouts. During review, map changed controls to stories and note any states that do not apply. Review the rendered result even when the component inventory and line coverage pass.

## Documentation and website

The user guides in [apps/docs](apps/docs/README.md) publish to [docs.tuki.run](https://docs.tuki.run). Preview them from your worktree root.

```sh
moon run docs:dev
```

Open the URL printed in the terminal. **Find a feature** filters the guide by task. Full-text search only works in a build, so run `moon run docs:build` first to try it. Stop the preview with **Ctrl+C**.

Every PR includes a [documentation review](AGENTS.md#documentation-review). For new features and changes to user-visible behavior, update the guides and visuals in the same PR. Check the rendered steps against the final build, including after integrating upstream changes. The [Tuki docs skill](.agents/skills/tuki-docs/SKILL.md) covers writing, testing examples, and capturing screenshots from Storybook. Run `moon run docs:validate` to type-check the site and build it. The build fails on a broken page link or heading anchor.

The landing page at [tuki.run](https://tuki.run) lives in [apps/website](apps/website/README.md). Preview it with `moon run website:dev`. Each site's README explains how it is published.

## Site performance

After installing workspace dependencies, install Chromium and run the affected site checks. Run each separately on an idle machine so the browser does not compete with another build.

```sh
pnpm exec playwright install chromium
moon run docs:performance --force
moon run website:performance --force
```

Each task checks and builds the site, runs Playwright against the build with its response headers, then runs Lighthouse CI three times per device profile on the home page. An extra unmeasured load comes first because Chromium’s first page on a fresh runner can block for a second or more. Only the three measured runs count towards the budgets. Lighthouse uses Playwright's Chromium by default. On Ubuntu, set `CHROME_BIN` to the path of a system Chrome installation if Chromium cannot start its sandbox. GitHub's Ubuntu runners provide this variable. On Windows, a graphics-path stall can hold the page for seconds and drop the mobile score to about 0.70. Copy the failed reports elsewhere first because the next run clears them. Then measure the target branch and save a trace of each revision with Lighthouse's `--save-assets`. Only if both traces show the same long `GPUTask` with almost no CPU time, set `CHROME_BIN` to Playwright's Chromium headless shell and measure both revisions again with every run and budget unchanged. Record the original failures in the PR.

The local server compresses text assets. The measurements exclude Cloudflare network latency and the analytics script injected in production.

| Home page | Mobile transfer | Desktop transfer |
| --- | ---: | ---: |
| Docs | 300 KiB | 300 KiB |
| Website | 55 KiB | 125 KiB |

On each profile the median performance score must be at least 95. Median largest contentful paint must stay at or below 2 seconds, cumulative layout shift at or below 0.05 and total blocking time at or below 100 ms. Transfer limits apply to the median of total bytes downloaded per run. Missing metrics, failed page loads and incomplete runs fail the check.

Inspect HTML and JSON reports in `test-results/lighthouse/<site>/<profile>/.lighthouseci/` or download the `lighthouse` artifact from Quality within 14 days. Check the largest resources and the screenshot selected for each viewport. Keep the [budgets](.github/quality/site-performance.ts) and tests in sync.

## Verification

Keep unit tests beside their modules. See [test ownership and focused runs](e2e/README.md) for package checks, feature folders, shared fixtures and CI shards.

For changes to shared views, transport or device behavior, use the [client performance checks](.agents/skills/tuki-client/SKILL.md). Record the workload, environment and before and after measurements. Include a [project context review](AGENTS.md#project-context-review) so repeatable fixes reach future contributors. The [Tuki quality skill](.agents/skills/tuki-quality/SKILL.md) walks through choosing tests, reading failures and adding mutation cases.

On pull requests, the Quality workflow checks that each proposed commit has its author’s [sign-off](CONTRIBUTING.md#sign-off). Commits that Dependabot authors in its own pull requests are exempt. Review the [pull request title](CONTRIBUTING.md#pull-request-title) before merging. Editing the title or description leaves Quality running. Run `moon run root:test-quality --force` to test change detection, sign-off, nightly release notes and packaging rules, the license policy and site budgets.

### Privacy review

Keep personal instructions, planning notes, profile data and exploratory designs outside the checkout. Use fictional data in examples and screenshots. For home paths, use the sample account `demo` or `example`. Choose a commit name and email you are comfortable publishing.

After staging your changes, run `moon run root:test-privacy`. This checks tracked filenames, common home paths and private key headers. Inspect the full diff, images, metadata and PR text for anything the check cannot detect. Record your findings in the PR and have an independent reviewer [repeat the privacy review](AGENTS.md#privacy-review) before merging.

### Run the checks

Run the [focused tests](e2e/README.md) locally. The [Quality workflow](.github/workflows/quality.yml) runs the full stages on GitHub. Follow the [required checks and merge rules](AGENTS.md#before-merging) for the exact PR head, permitted skips, integration and post-merge verification.

Use the commands below to reproduce a hosted failure or to change the checks themselves. A full run takes a long time and most of a machine's memory, so avoid running it in several checkouts at once. Verification needs `cargo install cargo-deny --version 0.22.3 --locked`. For coverage, first run `rustup component add llvm-tools-preview` and `cargo install cargo-llvm-cov --version 0.9.4 --locked`. It uses the pinned toolchains and requires Chromium for the browser tests.

To run what CI would select, run `git fetch origin main` followed by `moon run root:check-affected`. It uses the same committed-change planner as CI, prints the selected checks and runs them sequentially. Repository rules always run. Dependency and license policy changes select both license checks, as does a full run. A dirty tree, missing history, a branch behind the fetched target, or an uncertain comparison runs the full suite. Fetch first so a stale remote reference cannot hide upstream changes.

Run `moon run root:check` for full local verification, both coverage scopes, every mutation and both site performance checks. Unknown inputs and unsafe comparisons force the entire selected graph. The individual forced commands below remain available for diagnosis and baseline measurements.

### Merge queue

Run `moon run root:ci-report` to see open-to-merge minutes for the 50 most recently updated merged PRs into main and the last 20 completed Quality runs. The median and 95th percentile use nearest ranks and include time spent in draft and review. Count merges under 30 minutes before rounding. Within the 20 Quality runs, compare successful merge groups against a 15 minute budget from creation to completion, including runner waits and retries. Check the sample size and unsuccessful count alongside it. A cancelled run cannot count as a fast verification. Run and worker times are minutes. The slowest step and combined cache steps on the longest worker are seconds. Check the Rust cache hit and image version in the job summary. Elapsed includes time between attempts. Runner time adds concurrent jobs, excluding unassigned and copied results. The report separates cancelled main pushes with measured runner time from those with none. A push replaced while pending should use no runner time. Compare the longest job, maximum wait and total wait for verification and merge readiness separately.

When a same-repository PR closes, the cleanup job runs the script from the PR's base commit on `main`. It cancels remaining Quality work for that head and removes only caches scoped to that PR. Check the **closed** job in **Retire obsolete checks**. If it could not run, verify the closure and run `moon run root:retire-pull -- 101@fullSHA` from trusted main with the closed PR number and full head SHA. A reopened PR, a changed revision or a reused branch must never cause cancellation of new work.

Request queue entry as soon as local tests and independent review pass. If required checks are pending, enable auto-merge for the reviewed head. Verify a new queue entry in the timeline. After removal, auto-merge can still be enabled without an entry. Submit the same reviewed head again once the failure is resolved and admission passes.

On a PR targeting `main`, Quality checks the active rules for the merge queue and all five required GitHub Actions checks. Only then does it use the admission plan with sign-off, repository checks, unit tests for desktop, client, web, mobile, push relay, test helpers and Playwright fixtures, formatting, lint, types, the mobile build and both license jobs. Coverage, mutations, journeys and performance wait for the merge group. An unavailable API or missing protection falls back to the normal verification plan. A passing admission run cannot establish that the combined change passed verification.

GitHub tests each candidate with the changes ahead of it. Quality compares the merge group base with the synthetic head, restoring eligible Moon outputs under the same rules as a PR. Quality checks author sign-offs on each PR. A failed group can cause GitHub to rebuild later groups. Inspect the failed job before requeuing.

For rollout, merge the workflows first. Require `merge-ready` alongside the existing checks on `main`, then enable squash merging through the queue. Start with two concurrent builds, one to five PRs per merge, a 90-minute check timeout and a passing result for each entry. In Actions Performance Metrics, track queue time and job duration for Quality. Compare two queued PRs against their individual runs before increasing concurrency.

#### Batch reviewed changes before queueing

GitHub starts a build for each queue entry. Its [merge limits](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) only control how many finished entries land together. For independent changes that can share one squash commit, a maintainer can submit one draft per batch instead. Five green PRs then need one draft run and one queue run in place of five queue runs. Individual PR checks still run. Keep changes that need separate release notes, attribution or reverts on the ordinary path.

1. From a trusted checkout of `main`, use Git with a public sign-off identity and an authenticated GitHub CLI. Preview with `moon run root:merge-train -- 101 102 103 104 105`. The command fetches refs and builds Git objects without touching the index or working files. It prints combined trees and source pins. It leaves conflicts, empty contributions and singletons for separate review.
2. After reviewing the source PRs, run `moon run root:merge-train -- --publish` followed by the printed `number@fullSHA` arguments in order. Supply only independent, green PRs from this repository targeting `main`. Preview can inspect queued work. Publication refuses queued PRs and auto-merge so that a change cannot land twice. The command never removes an entry or changes a source PR.
3. Keep the command running. It opens a draft for each group of up to five, checks the exact candidate and splits a failed group in half against the same base. A singleton keeps its original PR. A failed parent stays open for diagnosis and the command exits nonzero even if both halves pass. Inspect interactions between halves before proceeding. Cancellation alone stops the train. Rerun with the same pins to resume an unchanged draft. If a source or `main` moved, review the new diff before starting again.
4. Before marking a draft ready, repeat the [integration and privacy reviews](AGENTS.md#before-merging), check that every source is still approved at the pinned head, update the title for release notes and record the combined evidence. Under **Privacy review**, record the independent findings and tick the generated checkbox for the exact batch commit. Queue only the reviewed candidate. Use `moon run root:merge-train -- --submit 201@fullSHA 101@fullSHA 102@fullSHA` with the ready batch and its ordered sources. This requests queue entry or enables auto-merge for that exact head while admission runs. Check the timeline and follow merge group verification. After verifying the squash on `main`, reconcile the source PRs against the landed tree. A squash does not preserve their individual commits.

#### Combine local reviews before starting hosted Quality

To avoid a separate Quality run per source, start independent work on branches from `main`. A maintainer can create or fast-forward the review base with `git fetch origin main` and `git push origin origin/main:refs/heads/merge-train/intake`. Open **draft** PRs against that base. Keep it on main's history. Never merge into it. Leave stacks, forks and changes that need separate commits on the ordinary path.

1. Run local checks and independent code and privacy reviews against `main`. Only offer changes that are independent and suitable for one shared squash. A clean Git merge cannot prove that two features work together.
2. From a trusted checkout of `main`, the owner runs `moon run root:merge-train -- --ready 101@fullSHA`. Replace `101@fullSHA` with the source PR number and the reviewed 40-character commit ID. This publishes a temporary branch `merge-train/ready/101` at that commit and collects marks for one minute. Five marks at registration trigger an immediate scan. A lone owner waits one additional minute for a partner. When the owner has no compatible partner, the command withdraws that exact mark. Follow the separate submission instruction, use the ordinary path against main and confirm Quality started. A new head needs fresh review and a new mark. For a withdrawal, delete only your own mark with `git push --force-with-lease=refs/heads/merge-train/ready/101:fullSHA origin :refs/heads/merge-train/ready/101`.
3. Each scan compares PR number order with trying the smallest file sets first. It uses the larger compatible set, preferring PR order on ties, then takes up to ten sources in PR order. It skips stale marks, queues, shared commits, overlapping files and merge conflicts. It opens drafts against `main` in groups of two to five. Each push consumes just the selected marks [atomically](https://git-scm.com/docs/git-push#Documentation/git-push.txt---atomic). If another owner takes a mark first, inspect the existing draft. Preview remaining work with `moon run root:merge-train -- --auto` or run `moon run root:merge-train -- --publish --auto` to assemble it. The train admits two active drafts across publishers. It limits admission to one while a merge group is active, when a Quality job has waited two minutes without a runner, or when a sample is incomplete. Two active merge groups stop new admissions. A lease on the shared admission ref prevents concurrent publishers from taking the same slot. If the train is full, leave the marks in place. After a draft lands, its owner runs the automatic publish command again to admit waiting work.
4. The owner who opens each draft follows its checks through completion. Recheck source heads, repeat the combined reviews, record evidence and tick the privacy checkbox for that batch commit and mark the batch ready. Immediately run the printed `--submit` command with `--intake` before the source pins. The intake drafts skip individual Quality runs. Never queue them alongside the combined draft. Close them only after verifying their changes on `main`.

Anyone with branch write access can create a mark. Verify the owner's review evidence and the exact source revisions independently. A mark conveys intent to batch. It grants no approval or merge rights.

For manual selection, preview with `moon run root:merge-train -- --intake 101 102`. Publish with `moon run root:merge-train -- --publish --intake` followed by the printed pins. Keep manually selected sources out of automatic selection.

If a push consumed the marks but opening the draft failed, check the candidate branch and its PR history. With the same base and heads, resume using the manual publish command with the same ordered pins. It can also split a failed batch for diagnosis. A retained branch keeps those source numbers reserved. If the base moved or a batch was abandoned, first confirm that the batch never merged, no PR on it is open and no owner is still publishing. Retire only that obsolete branch with `git push --force-with-lease=refs/heads/BRANCH:fullSHA origin :refs/heads/BRANCH` using the reviewed candidate branch and tip. Repeat source reviews against current `main` before marking again.

One train checks up to two batches concurrently. Ordinary PRs share one running job per worker and matrix index across the repository. Dependabot uses a separate pool. Main pushes run up to two verification groups and two mutation workers at once to leave room for merge groups. Each slot can hold [100 waiting jobs](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency). Same-repository train candidates, merge groups and main pushes use separate slots per run. This limits contention without guaranteeing available runners. Compare wait and execution times separately. If a queue fills, inspect cancelled jobs and rerun affected checks before merging.

### Resuming checks

After fixing a failure, commit the fix, fetch the target and repeat `moon run root:check-affected`. The planner compares the entire branch again. Moon checks each selected task against its inputs. A successful check can show as `cached` even on a new commit. A failed or unfinished task has no new result. Changing a fixture, dependency, configuration, lockfile or runtime invalidates the corresponding checks.

The affected planner can reuse deterministic builds, static checks and two output-free Node suites (`testing:test-resume` and `e2e:test-resume`). The direct `test` tasks stay fresh, including in `root:verify`. The E2E unit suite checks launch settings. Client units include real timing assertions and randomized tests, so they always run. Actual Playwright journeys, startup, integration, screenshots, coverage, mutations and performance still run when selected. A change confined to specs in one Playwright project runs every shard of that project. A fixture change runs both projects. Never count a rerun with `--last-failed` as complete verification.

Use `moon run root:check-affected -- --force` or `moon run root:check -- --force` for a fresh run. The second separator passes the option to the local driver. It starts a new cache generation before running anything because Moon can otherwise restore an older success after a forced failure. Follow the [pre-merge checks](AGENTS.md#before-merging) before landing a change.

To seed a checkout, set `TUKI_CHECK_SEED` for the command to the root of a trusted linked worktree of the same repository. This is optional. Use `root:check-affected` in both checkouts. Only completed static and unit check archives containing logs are eligible. Moon checks the hashes again. Use the same frozen install, runtime and tool versions. Never point the variable at an untrusted branch or share a writable cache, Cargo target, profile, generated files, browser state or coverage reports.

Use `moon run root:plan` to print the affected selection and local commands without running checks. It uses the same comparison as `moon run root:check-affected`. Uncommitted changes or missing history select the full suite. To apply a formatter, run the owning project's `format-fix` task, for example `moon run root:format-fix` for repository tooling or `moon run server:format-fix` for Rust and its TypeScript tests. Review the diff before staging.

The full local command submits all checks to one Moon graph with one task running at a time. Shared prerequisites, including protocol generation, web builds and site validation, run once within that graph. Normal and instrumented tests still run separately, and the coverage gate still requires both reports. Affected checks share one graph for tasks without extra arguments. Each Playwright shard, scoped report check and selected mutation run keeps its own arguments in a separate invocation. All local checks still run sequentially.

### Mutation builds

Quality enables incremental compilation only for the mutation command after restoring Rust dependencies. Repeated edits in a single source copy can reuse compiler work. Mutation checks retain third-party Cargo compilation artifacts in the worktree's ignored `target/mutations` directory. When every client shard is selected on a machine with at least eight available CPUs, 16 GiB of memory and two Cargo jobs, the half of the shards that holds only client cases runs in a second worker with its own `target/mutations-secondary` directory. The workers split the Cargo job budget and wait for each other even on failure. Without an explicit `CARGO_BUILD_JOBS`, an applicable Cargo configuration file keeps the run on one worker to respect any configured job limit. The first parallel run builds dependencies for the second target. Each target has its own lock. Mutation builds and cleanup keep intermediate files in that target even when Cargo has a separate build directory configured.

Every invocation copies pristine sources into a disposable workspace, clears the incremental directory and the three Tuki packages' artifacts, then reruns baselines and mutants. Workspace binaries embed their manifest directory and cannot be reused after that source copy is removed. `moon run root:test-mutation-cache` verifies both active workspace paths and retained dependency compilation. Its failing control omits cleanup.

An exclusive `.tuki-mutation-lock` file prevents concurrent use. If a process is killed without cleanup, check the PID recorded in that file and remove only the stale lock after the process and its Cargo, server and test children have exited. Never share this target across worktrees or with a running application.

### Run individual stages

```sh
moon run root:verify --force
moon run root:coverage --force
git fetch origin main
moon run root:mutations --force -- affected
```

Run these commands one at a time in each worktree. Verification and coverage both rebuild the web app. If one clears the output while Electron starts, the launcher can skip the web host and the test profile will lack `web.json`.

Run the affected mutation check on a clean commit that includes the fetched main branch. It prints the selected suites and uses the same planner as CI. A dirty tree, missing history or a branch behind main runs every case. Use `moon run root:mutations --force` to run all cases explicitly.

Verification runs documentation validation, the website check and build, dependency license checks, formatting, lint, type checks, Rust and Node tests, desktop, web and mobile client builds, the local notification relay tests, Playwright, built Storybook interactions and the direct Chromium test. Phone browser tests use OpenSSL from Git for Windows or the system path on Unix. Native builds run separately on machines with the corresponding SDK. Verification regenerates protocol bindings and checks them against the Git index. For intentional wire changes, run `moon run protocol:gen`, review the generated files and stage them with their Rust source before verification.

### Focused checks

Choose a suite by [test ownership](AGENTS.md#test-ownership). The [test guide](e2e/README.md) maps packages to commands and explains how to move a suite. Run `moon run server:integration` for WebSocket scenarios and `moon run e2e:run -- transcript.spec.ts` for one journey file.

Run `moon run client:test` for shared logic, `moon run desktop:test` for desktop units, `moon run web:test` for browser hosting and `moon run mobile:test` for native shell behavior. These checks run independently of a Rust build. Run `moon run root:test-boundaries` to check [Moon layers](.agents/skills/tuki-moon/SKILL.md#choose-the-layer), package imports, platform APIs and task dependencies.

Use `moon run desktop:test-startup web:test-startup` to exercise startup against the real server. Run `moon run server:integration-conversations` for one [server area](apps/server/tests/integration), `moon run web:integration` for phone pairing through the web host, `moon run mobile:integration` for the watch relay and `moon run testing:test e2e:test` for the fixture settings. Only web pairing requires both builds among these suites. The local server task runs one area at a time. Each integration area runs up to four test files at once. [Server coverage](#coverage-and-regression-checks) sets its own worker limit based on the available CPUs. Each file can start a server and several agents. The shared workspace test still drives 12 concurrent viewers.

Full Playwright runs and CI shards [isolate timing tests](e2e/README.md#run-one-area) and use two workers for other files on GitHub runners with four CPUs and on computers with at least six. The Playwright tests launch Electron with temporary profiles and disposable projects. They use a scripted ACP peer and the real Rust server and MCP transport. `stream.spec.ts` checks input in a live Chromium tab. On Windows it briefly locks the browser profile during shutdown. The server descriptor and temporary profile must both be gone when Electron exits. `cargo test -p tuki-server --test browser -- --ignored` drives headless Chromium directly through the MCP tools and a viewer socket. Its first run downloads the browser. Storybook uses two hidden Electron windows with separate profiles under the same CPU limits. Smaller machines and baseline recording use one window. Each window finishes the interactions, accessibility and visual checks for a story before taking the next. Instrumented runs clear the counters once and write one exclusive file per story before reporting coverage.

The optional `moon run desktop:test-providers` task uses local accounts and stays out of `root:verify`. Set both `TUKI_CLAUDE_ADAPTER` and `TUKI_CODEX_ADAPTER` to the [installed JavaScript entry points](#set-up). It checks settings preview, startup review mode, account status and slash commands without sending model prompts. Set `TUKI_TEST_PROXY=1` for a separate run with the scripted proxy and no existing proxy configuration. It records only discovery and session creation method names in a temporary folder.

For live turns, set `TUKI_LIVE_CODEX=1` or `TUKI_LIVE_CLAUDE=1` and provide only the corresponding adapter paths. This sends two short prompts per enabled provider using your account in a temporary project. The test disconnects and reloads before checking recall. When the agent offers native forks, a third prompt checks the inherited context and the test verifies that the parent is unchanged. Normal tests leave this off.

### Dependencies

[Dependabot](.github/dependabot.yml) opens weekly pull requests for Cargo, npm and GitHub Actions. Cargo and npm minor and patch updates are grouped by ecosystem. Action updates form one group. Version updates have a three-day cooldown. Security updates can arrive sooner. Quality checks these pull requests [one at a time](#coverage-and-regression-checks).

The [JavaScript license check](.github/quality/licenses.ts) accepts listed licenses and simple choices or combinations. Mixed expressions and unknown licenses require review. It also rejects Claude Code, Codex and their ACP packages in production dependencies. Keep agents and adapters out of source installs and desktop packages so users can choose what to install.

Local phone builds use a [version-specific exception for the biometric plugin](apps/mobile/README.md#dependency-review). Review the plugin again when updating it.

To accept a new license, add it to `deny.toml` or the JavaScript allowlist only if it is permissive for the whole project. Otherwise, add a named exception with the reason and record the review in the PR.

### Clean up a worktree

A finished task can leave tens of gigabytes behind. Run this from the root of the checkout once its PR has merged or you have handed the work back:

```sh
moon run root:clean
```

The [cleanup command](.github/quality/clean.ts) deletes this checkout's generated folders, including `target/`, coverage reports, packages and built sites. It also deletes the checkout's temporary folder, so never keep work there. Keep personal files outside these disposable folders. The command refuses tracked files, unignored work and linked output or cache paths. It keeps installed dependencies and Moon archives. Copy any evidence you need out of the generated folders first. The next build starts from scratch.

Run `node .github/quality/clean.ts temp` to create and print the temporary folder. It sits outside every checkout because [managed projects](libs/testing/README.md#managed-projects) require that. `root:check`, `root:check-affected`, `root:mutations` and the docs screenshot tools use it already. Before running a suite directly, set `TEMP` and `TMP` on Windows or `TMPDIR` on Unix to that path so a killed run leaves its profile there. `TUKI_TASK_TEMP_BASE` changes the parent directory. Clean up with the same value, or with the same system temporary directory if you left it unset. Otherwise the command cannot find the folder.

- The command deletes nothing if a recorded server, check or mutation run is alive, a program in those folders is running, a worktree of this repository sits inside them or Windows reports an open file. macOS cannot detect a running program that left no record, and Linux cannot detect other open files. Stop your own processes first.
- After a crash or an interrupted cleanup, run it again. The operating system can reuse the process ID a crashed server recorded. If the command names a record whose process is not yours, leave that process running and delete the record. It also removes marked temporary folders whose names match a checkout that no longer exists. If the checkout's parent directory is missing or empty, its drive may be offline. The command then prints the folder for you to check.
- It never deletes the output or temporary folder of another worktree. It cannot recognize a separate clone placed inside its own folders, so keep clones elsewhere. If `CARGO_TARGET_DIR` points outside the checkout, the command prints the path and leaves the folder alone.
- Run it before removing the worktree. A file in use can interrupt removal and leave the build output behind.

### Coverage and regression checks

For verification, [the planner](.github/quality/plan.ts) compares the base with the tested merge commit. See [queue admission](#merge-queue) for the checks before that comparison. Open the `plan` log to see the affected Moon tasks, scheduled jobs or reason for a full run. Every run checks the repository, privacy and provider rules. Those checks cover README and development guide changes. Contributor policies and the PR template also select server coverage because it runs the repository tests. The docs capture and composition scripts select root formatting, lint and type checks. A change to a site's preview tests selects its performance check. Changes to the [shared preview helper](.github/quality/site-preview.ts) select both sites. User guide changes also run the Docs browser and performance checks. The [tools](apps/docs/src/content/docs/agents/tools.mdx) and [workflow](apps/docs/src/content/docs/guides/workflows.mdx) guides supply Node test inputs.

[Package previews](.github/workflows/nightly.yml) build all three platforms for installer, packaging, dependency, launcher and update changes. Run that workflow manually for other changes that need packaged testing. Changes to the planner and release note parser alone use their repository tests. Nightly publication still compares all shipping changes with the previous published build.

The planner sends the remaining paths to `moon query affected --downstream deep`. A server integration test selects its area. A workflow run change selects agents, workflows and workspace. The queue module also processes draft edits and submissions across projects and clients, so it keeps every integration area. A mixed diff takes the union. Shared or unfamiliar server sources keep all areas, web pairing and the watch relay. CI divides selected areas between at most two Node jobs. Server coverage still runs every area to maintain comparable totals. A Node test change can run formatting, lint, type checks, Node tests and server coverage without Playwright or Storybook. The [mutation selection](.github/quality/mutations.ts) combines the protected operations, tests and fixtures touched by the entire PR. A prompt test selects the prompt cases. The paired workspace cases must catch a missing terminal permission check and a skipped file replacement. Shared server dependencies select the Rust cases. Unrelated changes skip mutations.

Pushes to main compare against the most recent successful Quality push on main. This includes outstanding changes from failed and cancelled pushes. Missing history, a non-ancestor or an unavailable Actions API forces full verification. Nightly runs at 02:17 UTC, published releases and manual runs check everything. Only scheduled and manual runs on main can publish [nightly packages](apps/desktop/README.md#installers-and-nightly-builds) after all gates pass. Shared configuration, protocol changes, deletions, moves and uncertain comparisons also select the full suite. Quality restores Moon archives on eligible PRs. GitHub scopes a PR cache to its merge ref and permits a fallback to main. Only main and same-repository PRs publish archives. A successful main push seeds the cache. An eligible PR writes a new key only when the archives change. Static and Node jobs can save completed tasks after a later check fails. Cancelled jobs skip the save. A missing archive costs a rerun. Unknown inputs and failed comparisons disable restoration. Verification and coverage install the workspace without the two sites. Site jobs install their own dependencies. Packaging keeps the full installation for license checks. The runners also cache pnpm packages and Rust dependencies. Docs checks, protocol generation, coverage and mutations run fresh.

GitHub runs the planner, repository checks and required gates on Ubuntu. When selected, the license check runs on both Ubuntu and Windows so it sees platform-specific dependencies. Separate Windows jobs handle Rust lint, Rust tests, static checks, built stories, Node tests and Playwright journeys. Merge groups use seven Playwright shards. Other runs use five. Full mutation runs have nine shards. The static job runs up to three Moon tasks at once. On admission it finishes static checks and protocol generation before running the unit suites in parallel. Other runners execute one Moon task at a time to protect timed WebSocket tests. The `verify` gate requires the repository checks, any selected license checks, every selected mutation shard, all selected groups and each selected [site performance check](#site-performance). One Ubuntu job measures Docs and then Website. Website still runs if Docs fails. On PRs and pushes, successful mutation shards need no separate runner for the `mutations` gate. That gate still reports failures independently and runs before scheduled and manual publication.

Quality lets the active push to `main` finish. One push can wait behind it. A newer push replaces that pending run, and the next run checks all changes since the last successful push. A new commit on an ordinary PR supersedes running and pending Quality runs for that PR. Dependabot pull requests share one queue instead. Their runs take turns, so a batch of updates never starts several full runs at once. A new commit waits its turn and does not cancel the run before it. [Leave a run alone](AGENTS.md#before-merging) when the only news is a newer `main`. A cancellation alone skips the final gates. A failed prerequisite still runs its gate so a required check records the failure.

On pull requests and merge groups, a failed shard stops its matrix peers. A failed repository check, site job, license check, verification group, coverage producer or mutation shard also requests cancellation of the rest of the run. The final merge gate rejects cancelled or incomplete verification. Check the failed step before resubmitting a candidate. Each coverage producer checks its thresholds after uploading its report so a missed threshold can stop other work early. The read-only coverage gate checks the downloaded reports again. A failure there does not cancel other jobs.

With a read-only token, as on most fork pull requests, only matrix cancellation works. Each gate rejects failed or cancelled jobs it requires. Node setup gets one retry. npm fetches and Cargo network operations have one retry for transient errors. After one confirmed lost hosted runner with no failed steps, [recovery](.github/workflows/recover-quality.yml) can retry that job and its dependents once on the current same-repository revision. It runs trusted default-branch code and leaves successful independent jobs alone. A removed merge group needs a new queue entry. For other confirmed infrastructure failures, inspect the evidence before using **Re-run failed jobs**. Never clear an assertion failure or timeout by retrying. Node integration tests fail after two minutes per test, with the test name in the report. The fixture fails if its own server misses the shutdown deadline. On pushes to `main`, nightly runs, releases and manual runs, a failure leaves other jobs running.

Run the matching command from the repository root to reproduce a failure. `moon run root:verify --force` runs all groups, documentation validation and repository and planner tests locally. Run the site performance tasks separately for affected sites. CI installs Playwright's Chromium shell for integration. If it's missing locally, run `pnpm --dir e2e exec playwright install chromium --only-shell` once.

| Command | Checks |
| --- | --- |
| `moon run root:verify-backend --force` | Rust formatting, lint, protocol bindings, server and protocol tests, direct Chromium test |
| `moon run root:verify-frontend --force` | Client builds and Storybook tests, plus static checks for clients, Playwright, reusable test helpers, packaging, integration and repository tools |
| `moon run root:verify-integration --force` | Package tests, server, web and mobile integration, server and client builds, and Playwright tests in Electron and the browser |
| `moon run root:typecheck testing:typecheck e2e:typecheck server:typecheck push-relay:typecheck` | Integration and Playwright tests, CI and docs tools, server helpers, scripted peers and notification relay |
| `moon run docs:validate --force` | Documentation validation, links, anchors and snippets |
| `moon run root:test-repository --force` | [Repository checks](.github/quality/repository) for guidance, documentation, Moon, workflows and coverage, plus privacy, provider terms and coverage reports |
| `moon run root:test-quality --force` | Application boundaries, planner, sign-off, titles, nightly, license policy and site budget tests |
| `moon run root:licenses-rust --force` | Rust dependency licenses and sources, using [`deny.toml`](deny.toml) |
| `moon run root:licenses-js --force` | Licenses of installed production JavaScript packages and every dependency in the [push relay lockfile](apps/push-relay/package-lock.json), using [the allowlist](.github/quality/licenses.ts) |

CI selects `moon run root:coverage-server --force` and `moon run desktop:coverage-ui --force` independently. The `coverage` gate requires each selected job to pass and checks its downloaded reports. Missing reports fail the gate. Run `moon run root:coverage --force` locally to produce and check both scopes.

Server coverage runs four Node test files at a time on machines with up to six available CPUs. Larger machines use up to eight workers, leaving two CPUs for the instrumented servers. Check the worker count in the coverage log when comparing runs. Mutation and server coverage builds omit Rust debug symbols as in CI. Debug assertions, overflow checks and coverage instrumentation stay enabled. Ordinary development builds keep their usual debugger settings.

The planner and gates use a read-only token. On every trigger, the six worker jobs request `contents: read` and `actions: write`. Only pull request failures trigger the cancellation step.

Tests use scripted adapters and temporary profiles. The GitHub integration tests use a [stand-in CLI](libs/testing/peers/github.ts). They need no GitHub login and cannot establish hosted write permissions. Live accounts and provider credentials stay outside CI.

| Check | What fails the check |
| --- | --- |
| `verify` | A dependency license outside the allowlist, an unknown license, a registry other than crates.io, or build, typing, formatting, lint, generated bindings, unit, integration, Chromium, Electron, web or built story failures. [Built stories](#storybook) require executed assertions, passing axe checks and reviewed [visual baselines](#visual-baselines). Missing or orphaned images fail the check. |
| `coverage` | Rust below 70% lines or 67% regions, Node below 55% lines or 80% branches, or instrumented Storybook below 60% lines or 55% branches. Both prompt submission modules, session changes, session options and the proxy module need 85% lines apiece. Composer, Message, SessionDialogs, InitialOptions and AgentAccount each need 55% lines. Missing reports or protected modules fail. |
| `mutations` | The [runner](.github/quality/run-mutations.ts) checks each [selected suite](.github/quality/mutations.ts) against a passing baseline. Each [case](.github/quality/mutations) must then fail at the intended assertion when a critical operation is changed or omitted. A build error, timeout, missing test or unrelated failure fails the gate. See [how to add and verify a case](.agents/skills/tuki-quality/SKILL.md#4-add-a-mutation-case). |

[Coverage measurements](.github/quality/coverage.ts) combine Rust tests with instrumented server processes started by the Node suite. Stable Rust reports source regions separately from branches. The [Node runner](.github/quality/measure-server.ts) combines integration, CLI startup, desktop unit, shared client and web host tests. Its report measures production TypeScript in desktop and the shared client plus `apps/web/host.ts` and `apps/web/start.ts`. It includes unimported files where Node discovers them and excludes tests and declarations. Missing client transport, web host or web startup coverage fails the check.

The Storybook report measures shared client modules loaded by the instrumented build. The scopes overlap and are reported separately. The jobs publish `coverage/rust.json`, `coverage/node.lcov` and `coverage/ui/`. Playwright, real-provider prompts and generated protocol exports contribute separate behavioral evidence.

[Workspace load checks](apps/server/tests/integration/workspace/workspace-load.test.ts) require 12 viewers to converge after 240 edits within 15 seconds with a 1 MiB attachment. Draft patches must stay below 2 KiB. [Generated tests](apps/server/tests/integration/workspace/wire-properties.test.ts) feed malformed commands through the real socket. [Client tests](libs/client/src/platform/browser.test.ts) check browser URL handling. Use the seed and path in a fast-check failure to reproduce its smallest case. Await every `fc.assert`, even around a synchronous property. Node otherwise marks the test as passed and reports the failure against the whole file.

### Visual baselines

The Storybook runner checks the layout and screenshot at 1100 × 800 CSS pixels and switches to 320 × 800 for phone stories. It starts with a smaller hidden window to catch display limits and disables display-specific subpixel text rendering. A canvas can contain the right pixels while Electron leaves the stream blank in a screenshot. Keep software rendering for the offscreen 2D canvas and software compositing. A computer with a GPU places scaled pixel art differently from a hosted runner without one. The runner collects memory every 25 stories, because V8 can keep each earlier page until the window stops responding. It stops after 20 failures. The runner checks the captured chart and the attachment thumbnail before it can write a reference. A blank thumbnail alone can fit inside the whole-image pixel budget. Verify the chart and the attachment thumbnail in **Browser → Screenshot Attached**. If the size check fails, fix the capture environment before reviewing baselines.

When a delayed tooltip can cover the result, call `userEvent.unhover` on the last button in `play`. An immediate check for an absent tooltip can pass before it opens. Leave **Phone → Disconnect Failed** open and check that the pairing address stays readable.

In phone stories, search results, connection status and composer controls can appear while the reply still shows raw Markdown. When the final view includes the reply, wait for the bold `river trail` text in `play` before taking the screenshot. Check both `desktop:test-storybook` and `desktop:coverage-ui` against the same baseline.

Chromium keeps animating native indeterminate progress bars when CSS animations are disabled. The screenshot step alone gives those bars a stationary center segment. Check the native control and the absence of a progress value in `play`. Keep determinate progress at a known value and compare two runs with the same inputs.

Electron renders fonts and native controls differently across systems. Windows references live directly in `apps/desktop/tests/visuals/` and macOS references in `darwin/` under that directory. Both sets must cover exactly the built stories. Other systems use their Node platform directory (for example, `linux/`) and need reviewed captures before visual verification can pass. The runner compares only the host’s image, using the same crops and pixel budget. Captured dimensions must exactly match that reference.

Inspect visual differences in `apps/desktop/test-results/visuals/`. For a deliberate visual change, first remove obsolete images from every set. Then set `TUKI_UPDATE_VISUALS=1` locally for one `moon run desktop:test-storybook` on each affected platform. Only that host’s images are written. Inspect the changed PNGs. With the variable unset, run `moon run desktop:test-storybook --force` and `moon run desktop:coverage-ui --force` on each platform. CI rejects baseline updates. Automated accessibility and pixel checks cover the tested states. Keyboard, screen-reader and layout review remain important.

# Tuki desktop

The Electron app starts or joins a local Tuki server, displays the shared React client and adds native desktop features.

Those native features are file dialogs, ACP registry installs with a trust prompt, sandboxed visuals, native browser tabs, system notifications, dictation and local backups. This package owns Electron-specific tests, including checks for the shared client's built stories. The [shared test workspace](../../e2e/README.md) runs cross-client scenarios.

## Where it fits

- The app builds with [`libs/client`](../../libs/client/README.md) and [`libs/protocol`](../../libs/protocol/README.md). Starting it also needs the [server binary](../server/README.md).
- Packaging uses the [shared release steps](../../libs/packaging/README.md) and includes the [web host](../web/README.md) and its assets for browser access. A local Electron build can run without them.
- **Used by:** people who use the Tuki desktop app. The shared Playwright runner launches this shell for tests that need a desktop viewer.

## Common tasks

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `moon run desktop:start` | Builds the app and the server, then opens the app |
| `moon run desktop:build` | Builds Electron independently of the server and web app |
| `moon run desktop:dev` | Opens the app with renderer hot reload |
| `moon run desktop:test` | Tests Electron logic and story checks without building other apps |
| `moon run desktop:test-startup` | Exercises the actual launch and backup processes with a disposable profile |
| `moon run e2e:run -- --project=desktop` | Runs the Electron-only Playwright specs |
| `moon run desktop:test-storybook` | Runs every built story's interactions, accessibility and visual checks |
| `moon run desktop:coverage-ui` | Measures client coverage from instrumented stories |
| `moon run desktop:typecheck` | Type-checks the Electron app, tests and packaging |
| `moon run desktop:lint` | Runs oxlint with warnings denied |
| `moon run desktop:format` | Checks Prettier formatting |
| `moon run desktop:format-fix` | Apply the formatting checked above |
| `moon run desktop:package` | Builds the installer for the current platform into `release/`: NSIS on Windows, ad-hoc signed DMG and ZIP on macOS, AppImage and deb on Linux |
| `moon run desktop:test-package` | Builds and launches the packaged app with a disposable profile. It sends a prompt only to a local scripted agent. |
| `moon run desktop:test-providers` | Starts [explicitly configured adapters](../../DEVELOPMENT.md#run-the-checks) with your local logins. It's optional and stays out of `root:verify`. |

## Layout

| Path | Purpose |
| --- | --- |
| `src/main/server.ts`, `src/main/launcher.ts` | Profile selection, server discovery, optional web host, process ownership and shutdown |
| `src/main/` | Local agent detection, registry installs, native tabs, visuals, dictation and backups |
| `src/main/menu.ts` | The Mac menu bar. Windows and Linux have no menu |
| `src/main/recognizer.ts` | Separate speech process that loads Parakeet or, on a separate graphics card, Whisper. [`speech-engine.ts`](src/main/speech-engine.ts) starts it, shares it between recordings and stops it after five quiet minutes |
| `src/main/recorder.ts`, `src/preload/recorder.ts` | Hidden page that holds the microphone in a session of its own and sends 16 kHz audio to `dictation.ts`. Closing the page releases the microphone |
| `src/main/live-preview.ts` | Reads the words since the last pause again while the recording is open. The final text still comes from the whole recording |
| `src/preload/browser-dialogs.ts` | Sandboxed website questions only. Keep the application bridge out of guest pages. Test the guest and the viewer together in [page dialogs](../../e2e/browser/page-dialogs.spec.ts). |
| `src/preload/` | Typed application bridge, a separate preload for provider reviews and the microphone page |
| `src/renderer/` | Mounts the shared client, imports legacy IndexedDB data and schedules agent update checks after the first snapshot |
| `packaging/` | Per-platform installer build (`build.ts`), NSIS script and the packaged smoke test |
| `tests/stories.ts`, `tests/story-window.ts` | Run the [client's built stories](../../DEVELOPMENT.md#storybook) in isolated hidden Electron windows |
| [`tests/story-states.ts`](tests/story-states.ts) | Protect critical outcomes for shared and private controls with completed play assertions and rendered state checks |
| `src/**/*.test.ts` | Unit tests beside the main process and renderer modules |
| `tests/*.test.ts` | Startup, backup IPC and Storybook tooling checks |
| `tests/<area>/*.spec.ts` | Electron-only scenarios run by the [shared Playwright config](../../e2e/playwright.config.ts) |
| `tests/visuals/` | Windows references at the top level and other renderers in platform directories. See [baseline review](../../DEVELOPMENT.md#coverage-and-regression-checks). |

## Rules and pitfalls

- Browser and Bookmarks share [native page setup](src/main/native-page.ts), including permission checks, popup activation and viewport sizing. Set the initial bounds before attaching the view to the window. Attaching a hidden view first left background controls outside its viewport. The [navigation test](tests/browser/navigation.spec.ts) fills and clicks an agent page before displaying it.
- [Bookmarks](src/main/bookmarks.ts) use one persistent session per bookmark. Keep these views outside the shared Browser tab map and debugger relay. In the [desktop test](tests/browser/bookmarks.spec.ts), check the same site in two bookmarks, reload the profile and verify that the cached icon appears without a site request. A scripted navigation without user activation can skip its history entry. Exercise Back after activating the link as a user. Check the icon after a redirect and the live origin after an unusually long navigation. Comparing with the saved hostname dropped redirected icons, and reusing the external link length limit could mislabel the current site.

- Opening Settings once read every conversation in today's backup. Reuse a successful daily review only while the same file appears unchanged. File metadata can miss edits. Keep startup, hourly checks, manual review and restore independent of this shortcut. The [backup IPC tests](tests/backup-ipc.test.ts) count helper calls, replace a file during review and check that a damaged restore leaves no partial profile.

- [Editor actions](src/main/editors.ts) use a project path resolved by the server. Pass the line number and path as one argument to an installed editor. The [file actions test](../../e2e/conversations/file-actions.spec.ts) keeps the test profile outside the project so it exercises the real path checks.
- The default session cancels browser downloads. A download link appeared to work for returned documents but saved nothing in Electron. Keep the session restriction and use the trusted attachment save handler with a user-selected destination. The [conversation journey](../../e2e/conversations/readability.spec.ts) reads back the saved bytes from Electron and the browser.

- The native title bar captures pointer events in draggable areas. Give header controls and labels with hover text `app-region: no-drag` in [titlebar.css](src/renderer/titlebar.css). Check the computed style in Electron, as the [account test](../../e2e/agents/accounts.spec.ts) does. A browser story can show a title even when the desktop window captures the pointer.

- On macOS, `Menu.setApplicationMenu(null)` keeps Electron's default menu. The focused page of the active window gets a **⌘** key first, and the menu acts on what it leaves unhandled. **⌘W** in the message box once closed the window and **⌘R** reloaded Tuki. Claim every key the Browser panel uses, including repeats while it is held. Leave the menu’s own keys alone with `macMenuKey` in [browser.ts](../../libs/client/src/platform/browser.ts). A streamed page once blocked **⌘Q**, and **⌃⌘F** opened Find. An inactive window sends the key straight to the menu, which once made a native key test report the wrong order. Confirm that the window is active (`isKeyWindow`) before trusting such a test. Automated key presses never reach the menu. The [menu test](tests/window/menu.spec.ts) checks what the panel claims.
- `webFrame.setZoomLevel` is temporary and a reload drops it. Set `webContents.zoomLevel` from the main process, which Electron saves. On a Mac, the [menu test](tests/window/menu.spec.ts) reloads after zooming and after a reset.
- On Unix, `writeFile` only applies its mode when creating a file. Use `chmod` when turning a fixture into an executable. In `agent-detection.test.ts`, verify the rescan finds the CLI and the stale choice still fails before review.
- A mounted iframe can still have an empty document. The built [HTML visual check](tests/story-states.ts) waits for its heading, slider value and progress value before capture. Its blank-frame control must fail. Keep the reviewed screenshot and pixel budget unchanged when fixing readiness.
- A label search for Message can also find Send message. In built stories, check the draft with an exact textbox role and name. The exact pull request story verifies the original draft and selected result before insertion.
- Load both UI and monospace fonts in the shared [fixture setup](../../libs/client/.storybook/preview.ts) before mounting stories. xterm caches row metrics at initialization; waiting for fonts only during capture leaves fallback-font dimensions in place. The setup rejects an unavailable terminal font, and the runner holds font delivery to check that xterm waits. Run `moon run desktop:test-storybook` and compare both stories with their existing baselines.

- Use explicit `.ts` extensions for local imports in scripts run by Node. Node strips types at runtime. Run `moon run desktop:typecheck e2e:typecheck` after moving tests.
- The test and packaging directories use ES modules. The Storybook harness writes its Electron entry to a temporary CommonJS file. The packaging smoke test also strips types before installing its test agent into `node_modules`.
- On Windows and macOS the header holds the native window controls. Keep buttons outside draggable regions. When changing the shared header height, align the Windows overlay and macOS traffic lights in the main process and check the narrow **Tools** menu. Check Settings and both sidebar states at the minimum window width in [window controls](tests/window/controls.spec.ts), then check dragging on each OS.
- Never open a real microphone in a test. Unit tests pass a fake recorder to `installDictation`. The [dictation journey](../../e2e/conversations/dictation.spec.ts) runs the real recorder on Chromium’s stand-in microphone (`--use-fake-device-for-media-stream`).
- Keep a reference to a `WebContentsView` that is not attached to a window. Electron destroys its page when the view is collected, which once ended every recording after a second or two. The journey records long enough to catch it.
- Whisper runs in the speech process only on a separate graphics card. The addon opens the first Vulkan device, so `speech-models.ts` tries a second process with `GGML_VK_VISIBLE_DEVICES=1` when built-in graphics come first. Without a card, the process exits with the `unsupported` code and `speech-models.ts` uses the downloaded command-line program. Preparing a card for the first time takes up to 40 seconds, so until the process reports ready both run and the first result wins. Measure before changing this: integrated graphics were no faster than the program and the addon’s processor path was several times slower.
- Windows locks a loaded speech model. Wait for `unload()` before replacing or removing its files. The packaged engine lives in `resources/speech` outside the app archive. When updating `sherpa-onnx-node` or `@fugood/node-whisper-win32-x64-vulkan`, review its linked libraries, refresh [the notices](packaging/speech-notices/NOTICES.txt) and run `moon run desktop:package desktop:test-package`.
- Validate the sender and web address before opening an external browser. The [link tests](../../e2e/browser/links.spec.ts) replace the OS launch and check both destinations.
- [Window placement](src/main/window-state.ts) saves normal bounds and maximization in the desktop profile. Resize, maximize, quit, run a background test window on the same disposable profile and reopen. Unmaximize to check the original size. Repeat after disconnecting a display. The [placement tests](src/main/window-state.test.ts) cover smaller work areas and invalid files.
- The [text menu](src/main/text-menu.ts) belongs to the main frame. Check an editable field and selected reply text in the [menu test](tests/window/text-menu.spec.ts). Leave links, terminals, browser guests and the drawing canvas to their existing handlers.
- Keep agent discovery separate from activation. Detecting a CLI does not authorize installing an adapter or starting a session. Check a fresh profile and an existing profile in both clients. See [agent setup](../docs/src/content/docs/agents/setup.mdx) and [source overrides](../../DEVELOPMENT.md#set-up).
- The main process resolves the program and opens a [sandboxed review window](src/main/agent-review.ts) without the application bridge. Accept one decision from that window only. Exercise both cancel and confirm in [the install tests](tests/agents/agent-install.spec.ts) and check the separate preload in the packaged smoke test.
- Reloading the desktop checks the browser host again. In the install tests, pass through only the redirect-free `HEAD` probe for the test profile's browser address. Counting it as an adapter download obscures the check that no download starts before approval.
- Run `moon run root:test-repository` after changing installer dependencies.
- `TUKI_VERSION` sets the packaged app and server version. On macOS, `@electron/osx-sign` v2 uses `sign()` to apply an ad-hoc signature to the app. The signer pins the app and helper entitlements so a dependency update cannot silently add permissions. The macOS smoke test reads each signed bundle with `codesign` and checks its full set of entitlements against the expected permissions for that app or helper. The package build checks that the Node runtime is unchanged. Both the DMG and ZIP contain this same app.
- On Windows the initial renderer could die while Electron still reported it alive. Keep the first document empty and opaque before loading the workspace. Run [the renderer tests](tests/startup/renderer.spec.ts) against the built app. Verify a new process and the last unsent edit without a debugger attached. Emitting the event alone missed the failure. Reload the window without reconnecting the native browser host, which would close its tabs.
- Set Electron's profile before taking the single-instance lock. Only the owning launcher stops a server. When testing [recovery](tests/startup/recovery.spec.ts), use a separate profile and remove `ELECTRON_RUN_AS_NODE` from the second Electron process. Verify the first process received the event. An exit code alone can hide a failed launch.
- Only a desktop launch opts into progress and categorized startup failures. Refresh the deadline when more conversations finish loading. Run both `desktop:test` and `desktop:test-startup` when changing the deadline. The [launcher unit tests](src/main/launcher.test.ts) check when a stalled child stops and when the error can appear. The [packaged launcher tests](tests/packaged-startup.test.ts) use real timers to check progress, unreadable data, attached owners and a killed web process.
- Never test against the installed app or your real profile. Tests create temporary profiles. For manual runs, set a task-local `TUKI_DATA_DIR` and `TUKI_WORKSPACE` in [the worktree’s temporary folder](../../DEVELOPMENT.md#clean-up-a-worktree). The app starts the server from the same worktree’s `target/`.
- On hosted Windows jobs, Quality sets `TEMP` and `TMP` to the runner's temporary directory. Keep the workspace and profile under the same resolved path. A Windows short name can change file URLs and make a profile look like a linked directory.
- Use the [shared fixtures](../../e2e/README.md#share-fixtures) for isolated profiles, server environments and paths.
- Run installer, upgrade and uninstall checks only in a disposable Windows account or VM. A custom install folder still shares per-user shortcuts and registration.
- Electron stops only processes it starts. If `web:start` or `server:start` already owns the profile, quitting Electron leaves that server running. When Electron starts the server, it also launches `host.ts` if `web/dist/index.html` is available. From source, run `moon run web:build` first for phone browser access.
- [Verify the web listener](../web/README.md#rules-and-pitfalls) whenever the renderer requests an endpoint. A stale `web.json` once exposed an unrelated listener. The [startup tests](tests/packaged-startup.test.ts) check that the API stays available when the browser starts late, fails verification or stops.
- When Electron starts the server with both `TUKI_REMOTE_ORIGIN` and `TUKI_REMOTE_PORT` set, closing the window hides it in the system tray and keeps phone sessions running. Choose **Open** to return to the same window or **Quit** to stop the host. If Electron can't create the tray menu, the window closes normally. Check window closure separately from process exit in [phone-background.spec.ts](../../e2e/pairing/phone-background.spec.ts). On macOS the app runs until you quit it.
- Use the test file listed in [Regression cases](../../AGENTS.md#regression-cases) for each kind of change. Use two real viewers for shared state.
- Check warning text in the built story and inspect the new screenshot. A short change to the account warning once passed the pixel comparison against an outdated image because it affected too little of the screen. Run the [account checks](tests/story-states.ts) through `moon run desktop:test-storybook` and compare the words with the reviewed image.
- macOS can fade the activity timeline’s native scrollbar while accessibility checks run. Exercise scrolling and restore the exact position before capture. Check the same reference after pausing between the interaction and screenshot.
- Never update visual baselines in CI. To accept a deliberate change, follow [Coverage and regression checks](../../DEVELOPMENT.md#coverage-and-regression-checks).

## Installers and nightly builds

Windows uses NSIS. The [workspace overrides](../../pnpm-workspace.yaml) omit the unused Squirrel installer and upgrade ASAR and Universal together. Squirrel and ASAR 3 pull in the callback version of `glob`, and Universal 2 expects ASAR's old default export. When updating Electron Builder, recheck these overrides, run the repository tests and run `moon run desktop:test-package --force` on each build platform.

Run `moon run desktop:package` from the repository root on the target platform. You can build locally or on a CI runner.

| Platform | Files in `apps/desktop/release/` |
| --- | --- |
| Windows x64 | per-user NSIS installer `Tuki-Setup-<version>-x64.exe` |
| macOS arm64 | `Tuki-<version>-mac-arm64.dmg` and `.zip`, ad-hoc signed |
| Linux x64 | `.AppImage` and `.deb` |

Each includes Electron, the Rust server, `web/host.ts`, `web/dist/`, Node.js and npm. The bundled Node runtime runs the web host. Agents and adapters are installed separately. The build checks the Node binary against the official pinned release for that platform. It never signs with a Developer ID or Windows certificate and never publishes. Set `TUKI_VERSION` to stamp the app and server with the same version, for example `0.1.0-nightly.20260101.1`. Only packaged nightlies check GitHub Releases. Registry agent updates are separate.

The installed name is **Tuki (Beta)**. Keep the package name `tuki`, app ID `app.tuki.desktop`, profile constants, update cache and download names stable. Windows uses `Tuki (Beta).exe` and checks both executable names during an upgrade. If the old `Tuki.exe` existed, keep that path as a hard link for custom shortcuts. The disposable runner simulates this path by renaming the installed executable before reapplying the installer. Keep `Tuki.app` and its helper names on macOS so Finder replaces the previous bundle. The Debian package keeps `tuki.desktop` and uses `tuki-desktop` for its executable. Its pre-install script removes only the old desktop alternative so the CLI can use `tuki`. Check the generated package metadata and scripts with the [packaged smoke test](packaging/smoke.ts).

### Browser maintenance

The daily [Browser updates workflow](../../.github/workflows/browser-updates.yml) produces a reviewable patch when stable Electron or Chrome for Testing advances. It has read-only access. Download the artifact from a successful run, check its base commit, review the upstream releases, apply it in a clean worktree and submit it through the normal pull request checks. Check breaking changes before accepting a major version. The lockfile alone cannot update the FFmpeg pins or the standalone server's archive hashes. The existing package and source checks still apply.

For a browser compatibility warning, compare the outgoing main document request with the actual engine in a fresh profile. WhatsApp Web rejected the desktop app token and the standalone HeadlessChrome product. Test signed out in both Bookmarks and Browser, then navigate to another origin and verify the original header. Keep changes scoped to that exact HTTPS origin and preserve the runtime version. Never capture login codes.

### Nightly updates

[The desktop updater](src/main/updates.ts) checks immutable prereleases and passes a verified file to electron-updater on Windows and Linux AppImage. Other packages, custom profile launches and desktops attached to standalone servers link to the release. The renderer can request an action for the offered version. It cannot choose an installer or feed. Keep automatic installation on quit disabled. The NSIS installer waits for graceful exit and refuses a remaining instance. AppImage replacement stages a verified file beside the original before renaming it.

Restrict the GitHub Actions environment `nightly-signing` to the main branch. Only the publish step reads `TUKI_UPDATE_SIGNING_KEY`, a base64 PKCS#8 Ed25519 key matching the embedded [SPKI public key](src/main/update-key.ts). Losing the key requires a manual upgrade to trust a new signer. Keep a protected backup. Never expose the signing key to packaging or pull requests. The updater dependencies ship with their license texts in the runtime notices.

On the disposable GitHub-hosted Windows runner, `TUKI_TEST_INSTALLER=1` installs and reapplies the same NSIS package with `--updated`, checks the shortcut target, app ID and replaced metadata, reopens a saved draft and uninstalls. When upgrading across the rename, verify one Installed Apps entry, one working Start menu shortcut, notifications and the original profile. Check that a second launch focuses the first window. For end-to-end verification, test two successive builds in a disposable account or VM. Hold a draft and start a turn. Confirm restart is blocked, finish the turn and save the draft. Dismiss the offer and reopen it in Settings. Quit normally and check the old version. Choose Restart to update, check the reopened version and read the draft. Repeat with a second instance running and confirm it stays open.

For the packaged smoke test, install Playwright's test browser once with `pnpm --dir apps/desktop exec playwright install chromium --only-shell`. Run `moon run desktop:test-package` to build and launch the packaged app with a disposable profile. On Linux, run it under a display such as `xvfb-run -a`. Windows also checks the installer's Context Unifier opt-in. Check installation, upgrades and removal separately in a disposable account or VM.

The smoke test once waited for **Select model** before any agent was installed. On an empty profile, check that **Choose an agent** is available and pressing Enter preserves the draft. If Tuki detects a local CLI, the button reads **Choose another agent**.

After installing the scripted agent, select it on desktop. The [package test](packaging/smoke.ts) once waited for the desktop picker in a paired browser. Paired browsers cannot configure agents, even on localhost. Check that the agent name is visible, the **Select model** button is absent and both viewers receive the reply.

On restart, check the saved project’s named sidebar menu separately from the current thread’s **Project actions** button. A partial name match once mistook the sidebar menu for an action in **No Project**.

[Nightly](../../.github/workflows/nightly.yml) runs daily at 02:17 UTC or manually on main. It calls Quality for verification, coverage and mutations before planning a release. Running Quality on its own never builds release packages.

When those checks pass, Nightly compares that commit with the last published nightly. Failed builds and drafts never advance the comparison.

Nightly skips packaging if the changes cancel out or only affect guides, the website, the mobile shell, the standalone notification relay or tests outside the app. Changes to the shared client or phone host still require installers. It checks Moon’s `desktop:package` and `cli:package` inputs so a guide bundled in the app would still trigger a build. It builds all three platforms on the first run, for unrecognized changes or if the comparison fails.

When a build is needed, all three platforms package and smoke-test the same commit. The workflow publishes a pre-release tagged `v<version>-nightly.<YYYYMMDD>.<run>` with every installer, the three [CLI archives](../cli/README.md), the matching `FFmpeg-source.tar.gz`, a signed `nightly.json`, the Windows block map and a `SHA256SUMS` file. It skips commits that already have a nightly and keeps the newest 14.

- To check for a new nightly now, run Nightly manually on main. The same comparison applies.
- Set `PAUSE_NIGHTLY` to `true` to pause scheduled and manual publication while keeping Quality active.
- GitHub CLI uploads all files to a draft before publishing. If an upload fails, re-run all jobs to get a new tag with the attempt number appended. A partial draft is never counted as published.
- With repository-wide immutable releases enabled, published assets and tags are locked. Publish a new build to replace a download. A deleted immutable release's tag can never be reused.

Keep the alternate FFmpeg library. Removing the DLL crashed the renderer before a plain page loaded on Windows. When updating Electron, match its Chromium version to the FFmpeg revision in Chromium’s DEPS, update the [source and library pins](packaging/ffmpeg.ts) and check the release’s alternate binaries before signing. From the repository root run `moon run desktop:ffmpeg-source` on Linux before packaging. The source upload must succeed before any preview binaries can be shared. Inspect the source archive for the applied Electron patches, build settings and LGPL text. Ship that archive alongside redistributed desktop downloads.

On macOS, electron-builder copies only `Electron.app` from the unpacked distribution. That once left both license files outside the bundle. Keep them in `mac.extraResources` so they enter `Contents/Resources` before signing. The Mac package test compares both files in the signed app with the originals.

Not done yet: Developer ID signing and notarization for macOS, Windows code signing, ARM builds for Windows and Linux, Intel Mac builds and build provenance attestations.

### Release notes

Nightly lists the commits since the last published nightly under **Breaking changes**, **New**, **Improved**, **Fixed** and **Other changes**, using their [typed titles](../../CONTRIBUTING.md#pull-request-title). It leaves out internal types and links the full comparison. Commits without a type and reverts go under **Other changes**, so no change disappears from the notes because of a bad title. If GitHub can’t compare the two commits, nothing is published and the next run tries again. **Release notes** in the app opens the release on GitHub.

## Related docs

- [Set up a development build](../../DEVELOPMENT.md#set-up)
- [Run the checks](../../DEVELOPMENT.md#run-the-checks)
- [Install a preview package](../docs/src/content/docs/nightly.mdx) for people using Tuki
- [Test the effect of an action](../../AGENTS.md#test-the-effect-of-an-action)

Use [testing](../../libs/testing/README.md) for Node helpers and [Playwright fixtures](../../e2e/fixtures) for Electron journeys.

## Agent installation

A cancelled review once refreshed the list and reported a successful update. Return cancellation to the caller and confirm the saved provider, version and installation ID before reporting success. Check both [first installation](tests/agents/installation.spec.ts) and [manual update](tests/agents/agent-install.spec.ts). Keep [version comparison](../../libs/client/src/platform/agentVersions.ts) separate from provider lookup. Importing SemVer from the lookup module broke the [watch mutation tests](../mobile/watch.test.ts), which install only the watch dependencies. Compare releases by SemVer precedence. Changed vendor labels need manual review and only plain stable versions can share an automatic approval.

Desktop and the [CLI](../cli/src/agents.rs) check the [same npm cases](../../libs/testing/npm-packages.json). Match the pinned name and version in the expected package folder. Accept a string, the unscoped package command or aliases for one target. Reject ambiguous maps and files outside the package. Run `moon run desktop:test cli:test` after changing either installer. Desktop allows npm scripts after trust review and can use the packaged runtime or system Node during development. The CLI passes `--ignore-scripts` and uses its host runtime.

# Tuki CLI

Run a Tuki host under the current OS account without starting Electron. See the [headless guide](../docs/src/content/docs/guides/headless.mdx) for installation, network access and service commands.

## Where it fits

- The Rust CLI uses the [protocol](../../libs/protocol/README.md) and starts the [server](../server/README.md) and [web host](../web/README.md) as executables.
- The server locks the profile and owns agents, sessions and authorization. A local owner request uses the same command handlers as desktop without opening a conversation. The web host never proxies the administrative route.
- The CLI and desktop can use the same profile. A foreground host must acquire ownership. An existing server keeps its configuration and lifetime.

## Common tasks

Run these from the repository root with the [isolated environment](../../DEVELOPMENT.md#set-up).

| Command | Result |
| --- | --- |
| `moon run cli:build` | Build just the CLI |
| `moon run cli:start` | Build the prerequisites and run a foreground host |
| `moon run cli:test` | Test command validation, service definitions and update rollback |
| `moon run cli:test-startup` | Launch the real CLI, server and web host against temporary profiles |
| `moon run cli:lint cli:format` | Check Clippy and formatting |
| `moon run cli:format-fix` | Format Rust and TypeScript sources |
| `moon run cli:test-package` | Create a native ZIP in `out/`, extract and exercise it without Electron |

## Layout

- [main.rs](src/main.rs) defines the command line. [host.rs](src/host.rs) manages process ownership and local requests. [network.rs](src/network.rs) validates origins and owns the foreground Tailscale Serve process.
- [agents.rs](src/agents.rs) registers explicit executables or pinned npm adapters. Sign in through the agent itself.
- [service.rs](src/service.rs) registers login startup. [update.rs](src/update.rs) checks the archive and swaps the stopped installation. The previous components stay in a backup directory.
- [package.ts](package.ts) uses the [shared release steps](../../libs/packaging/README.md) to package matching binaries, Node, npm, web assets and third-party notices. Keep the notices under `runtime/` so the CLI updater replaces them with the bundled dependencies. Build natively on each supported platform with tar on Windows or zip and unzip on Unix. Set `TUKI_VERSION` to stamp a preview.

Desktop ships the same executable in its resources under `bin/`. It shares the server, Node and web files one directory up. Update the app as a unit. Only the standalone ZIP owns a CLI update manifest. The [desktop package check](../desktop/packaging/smoke.ts) exercises both runtime discovery and update refusal.

## Rules and pitfalls

- Release a Unix test lock explicitly before checking that another operation can proceed. Closing one descriptor can leave the lock held through a duplicate. The [service test](src/service/tests.rs) retains a copy and requires immediate installation eligibility after unlocking.
- Resolve the temporary parent with `realpathSync.native` before creating a test profile. A symlink in the path prevented SQLite from reopening the device list. The [startup test](tests/host.test.ts) supplies an alias and checks that the second host sees the same device.
- On Linux, `tuki doctor` asks the bundled server for `--check-browser-libraries`. Keep this check offline. The server owns the [library names and package hints](../server/src/browser/chromium.rs).
- Keep the CLI in its own directory. The desktop executable can have the same name. Use an absolute CLI path when testing both.
- An interrupted swap leaves `.tuki-update` in the installation directory. Keep the journal, `.stage-ID` and `previous-ID` together. Run `tuki update --recover` from the installation or use the executable in `previous-ID` if the original is missing or Windows requests it. The ID is in the journal. The [update tests](src/update/tests.rs) stop a child after every rename and check the restored bundle before allowing startup.
- A process can exit during extraction, before there is a journal. Write the transaction ID to `.extracting` first. Only clean marked stages when the installation lock is held and no swap needs recovery. Keep the latest backup until another update succeeds. Test busy bundles, mismatched markers and unrelated files before changing cleanup.
- Pass an absolute `TUKI_DATA_DIR` or `--data-dir` for a disposable profile. `host.json` stores the saved access mode. A service uses the same profile after login.
- Keep the supervisor's stdin handles open until shutdown. Dropping them while waiting for a child causes premature shutdown. The [startup journey](tests/journey.ts) checks repeated administration, refusal to take over a busy profile and clean shutdown.
- Use the paired loopback port for a private HTTPS proxy. Never log an owner link, pairing URL or credential. A remote workspace stays subject to server authorization even on a large display.
- The [linked hosts preview](../docs/src/content/docs/reference/cli.mdx#link-two-hosts) requires `TUKI_LINKED_HOSTS=1` on both servers. Invitations default to listing. Only `hosts invite --control` grants conversation and workspace access. Read invitations from a prompt or trusted pipe with `hosts link --stdin`. Never pass the link as an argument. The [startup journey](tests/journey.ts) checks two profiles, revocation and refusal of stale removals.
- A second link operation could spend its administration deadline waiting behind a slow peer. Reject overlapping link changes before contacting the peer. Hold a connection before its greeting in the CLI journey, try an unlink and verify that the saved revision remains.

Use `moon run cli:typecheck cli:lint-ts cli:format-ts` for the packaging script and CLI journeys. These [static checks can resume](../../DEVELOPMENT.md#resuming-checks). Pass `--force` to rerun them.

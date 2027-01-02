# Tuki web

Tuki web serves the shared React client and connects browsers to a running Tuki server.

Moon builds the page and the server independently. `start.ts` launches `tuki-server --standalone --exit-on-stdin-eof`, waits for the profile and API port, then starts or finds a browser host. The launcher prints a loopback address. Pair each browser on desktop or with `tuki pair --local`.

## Where it fits

- The page builds with [`libs/client`](../../libs/client/README.md) and [`libs/protocol`](../../libs/protocol/README.md). Startup also needs the [server binary](../server/README.md).
- [Desktop](../desktop/README.md) packages the web host and assets for local browsers and paired phones. The [native apps](../mobile/README.md) carry their own screens.

The web build writes Brotli and gzip copies beside large text assets. Ship the complete `dist/` directory. Both listeners negotiate the encoding and cache only content-hashed assets. Keep the entry page, service worker, private routes and errors uncached so an old tab can recover after an update. Run [the listener tests](host.test.ts) and [the recovery journeys](../../e2e/browser/load-recovery.spec.ts) with a built client. Check the second network request and the restored draft. Remounting a rejected React lazy component alone once left the whole page blank.

Both listeners accept fixed public files and single filenames under `assets/`. Build file paths from those names, including for compressed copies and existence checks. Parse encoding offers with literal separators and trim each field. A whitespace pattern once made the host rescan long headers. The listener tests send raw paths and check negotiation with whitespace and malformed weights.

Keep the pairing screen's key on the error boundary. A failed workspace once hid the revocation message because React retained the boundary's error across the session change. The [pairing recovery test](../../e2e/browser/pair-recovery.spec.ts) fails the phone layout, revokes access on desktop and checks the new pairing screen.

An unsaved commit message once blocked Reload even after the workspace lost access. Keep the warning while the editor is hidden or the connection is offline. Release it when the host closes. The [workspace test](../../e2e/pairing/workspace.spec.ts) pairs again in the same tab and reloads after a failed download.

## Common tasks

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `moon run web:start` | Starts or reuses the API and web host and prints the local address |
| `moon run web:build` | Builds the page into `dist/` without building the server |
| `moon run web:test` | Tests the local and paired listeners with temporary assets |
| `moon run web:typecheck` | Type-checks the browser entry, web host and startup code |
| `moon run web:integration` | Builds web and server and checks [phone and local browser permissions](tests/integration/pairing.test.ts), including refusal to set or clear account access defaults from localhost |
| `moon run web:test-startup` | Checks [standalone startup](tests/launcher.test.ts), profile reuse and shutdown with the Rust server and a temporary profile |
| `moon run web:lint` | Runs oxlint with warnings denied |
| `moon run web:format` | Checks Prettier formatting |
| `moon run web:format-fix` | Apply the formatting checked above |

## Layout

| Path | Purpose |
| --- | --- |
| `start.ts` | Starts or attaches to the API, manages the processes it starts and prints the link |
| `host.ts` | Serves assets, forwards selected requests and records the active listener in `web.json` |
| `index.html`, `main.tsx` | Mount the full workspace or the paired companion or workspace view |
| `public/` | Install manifest, phone icons and the offline navigation fallback |
| `vite.config.ts` | Page build |
| `moon.yml` | Independent build and startup prerequisites |

## Rules and pitfalls

- A fresh profile starts with no agents. [Connect an agent](../docs/src/content/docs/agents/setup.mdx) on desktop using the same profile or supply a trusted Node.js adapter through `TUKI_CLAUDE_ADAPTER` or `TUKI_CODEX_ADAPTER` before starting the web host. Attaching to a running server leaves its configuration unchanged.
- Forward local `/client` only to the restricted `/paired-client` route. Passing the API workspace socket through here previously let a private URL skip pairing. The [listener tests](host.test.ts) check the route and reject browser streams and visuals. The paired listener marks its page with `data-paired` and forwards only `/pair`, the `/client` socket and the `/host` socket for linked hosts to Rust’s restricted listener. `/host` accepts no `Origin`, and every other socket requires one. Keep health, browser control and MCP routes off the web host.
- [Enable phone access](../docs/src/content/docs/guides/phone.mdx) before starting the server. Forward only `TUKI_REMOTE_PORT` through the private HTTPS proxy at `TUKI_REMOTE_ORIGIN`. When web starts the server, Rust chooses an internal phone port. A server already listening on the configured phone port can accept native apps directly. Restart with web first for phone browser access.
- A workspace invitation opens the shared workspace with the capabilities in the server grant. Existing invitations retain the companion role. HTTPS pairing exchanges a one-use link for a secure HttpOnly cookie. Loopback stores a separate browser credential in origin-specific storage because cookies span ports. The [pairing tests](tests/integration/pairing.test.ts) check one-use access and workspace limits. The service worker shows encrypted Web Push alerts and explains how to reconnect when navigation fails. A click passes the grant ID and thread ID to the paired client, which checks the current grant before opening anything. Verify both warm and cold clicks in the [notification tests](tests/integration/notifications.test.ts). It never saves credentials, conversations or app bundles.
- A local pairing grants workspace access with files and Git. Only an explicit CLI grant can enable a remote terminal.
- Web and desktop share a profile by default. For tests set `TUKI_DATA_DIR` and `TUKI_WORKSPACE` to absolute paths for a disposable profile and project. Put both in [the worktree’s temporary folder](../../DEVELOPMENT.md#clean-up-a-worktree). The launcher uses the debug server in the same worktree’s `target/` unless `TUKI_SERVER_BIN` names another one.
- Desktop starts the host with `--optional-phone`. If the paired port is busy, keep the local page available. Reuse once dropped `phoneUnavailable`. Preserve it in `WebHostReady`, `RunningWebHost` and the [reused address](host.test.ts). A CLI host still requires its requested phone listener.
- Before sharing a browser address, match the live API, launcher and host processes with the profile. A standalone web launcher can itself own the page. Require a successful loopback `HEAD /` without redirects and match `X-Tuki-Host` and `X-Tuki-Instance`. Older hosts omit the instance ID in both places. The [shared discovery tests](../../libs/testing/web-host.ts) exercise all three callers with a second listener. These checks detect stale addresses. They cannot authenticate a process that can read and replace the profile.
- Keep the host's exclusive lock on the empty `web.lock` file until `web.json` is removed. The operating system releases the lock on exit. Checking and deleting a stale address in separate steps let concurrent launchers replace each other. The [host tests](host.test.ts) race eight callers against one stale address.
- Keep the preferred loopback port in `web.port` under that lock. Changing ports on every restart put browser sketches out of reach because local storage belongs to one origin. Only the active address goes in `web.json`. If the preferred port is busy, warn the local browser and leave the saved port intact. Bind the configured phone listener first and never move it. The [host tests](host.test.ts) cover a busy port, recovery and a collision with the phone listener.
- Start web twice on the same profile. The second command should print the same link and exit. With an API already running and no browser host, the web command stays open. Stopping it leaves that API running. Check both orders in the [startup tests](tests/launcher.test.ts).
- Each browser window keeps its own selection. Desktop remembers its selection across launches.
- Keep the API client token in the private launcher descriptor. Browser pairing made it unnecessary in the web host result. The [concurrent startup test](host.test.ts) checks both new and reused hosts omit it.

## Related docs

- [Run from source](../../DEVELOPMENT.md#set-up)
- [Desktop and web](../docs/src/content/docs/desktop-and-web.mdx)

The host tests use [shared Node helpers](../../libs/testing/README.md) to launch the server in isolation.

# Tuki protocol

The Rust crate `tuki-protocol` defines the messages shared by the Tuki server and its clients. It exports TypeScript types through `@tuki/protocol` and shared profile names and versions through `@tuki/protocol/constants`.

## Where it fits

- **Depends on:** nothing inside Tuki.
- **Used by:** [Server](../../apps/server/README.md) and [CLI](../../apps/cli/README.md) as a Rust crate, and [client](../client/README.md), [desktop](../../apps/desktop/README.md), [web](../../apps/web/README.md) and [mobile](../../apps/mobile/README.md) through the generated bindings.

## Common tasks

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `moon run protocol:gen` | Regenerates the TypeScript types and constants from Rust |
| `moon run protocol:check-bindings` | Regenerates and fails if the committed bindings differ |
| `moon run protocol:test` | Runs the crate's tests, excluding the export |
| `moon run protocol:lint` | Runs Clippy with warnings denied |
| `moon run protocol:format` | Checks `rustfmt` |
| `moon run protocol:format-fix` | Apply the formatting checked above |

## Layout

| Path | Purpose |
| --- | --- |
| `src/lib.rs` | Client and server messages, private launcher descriptors (`RunningServer`, `RunningWebHost`), the web child's `WebHostReady` reply, profile directory names, protocol versions and the agent and browser types |
| [src/workspace/project.rs](src/workspace/project.rs) | Optional project action resource class and local job summaries. Omit unchanged jobs from workspace patches and send an empty list when the last job exits. |
| `src/workspace/boards.rs` | On-demand drawing reads and revision-checked saves. Viewer actions manage grants. `PendingBoard` lists open requests for the owner’s project list. `BoardLoss` tells a guest whether to wait, and never distinguishes a deleted, archived or revoked board. Peer actions only request, read, save or leave a board on the original server. |
| `src/workspace.rs`, `src/workspace/` | Named workspace commands for thread organization, projects, GitHub, workflows, phone access, push registration, transcript paging and on-demand activity timelines controlled by the shared Thread profiler setting |
| [src/workspace/replies.rs](src/workspace/replies.rs) | Typed socket results and the generated reply lookup for workspace commands and nested actions |
| `src/workspace/viewer.rs` | Viewer credentials, selection, phone pairing and workspace patches |
| `bindings/` | Generated TypeScript. Never edit it by hand. |

## Rules and pitfalls

- Derive `TS` on wire types. The [binding generator](src/bindings.rs) follows their fields and writes a single sorted module. Register a type there only if the client needs it independently and no existing export reaches it. This includes types carried as raw JSON. Individual export tests used to rewrite the same file and could leave partial declarations. Run `moon run protocol:check-bindings` and review any removed public types. The generator maps large integers to JavaScript numbers for JSON. Keep values within the safe integer range or send strings for exact identifiers.

- Use `#[serde_with::skip_serializing_none]` when every absent option in a message should be omitted. Keep individual field rules when a missing key and a JSON null have different effects. Check [sparse changes](src/lib.rs) with false and empty values and [viewer patches](src/workspace/viewer.rs) with an explicit clear. Run `moon run protocol:test protocol:check-bindings` to check the wire format and generated types together.

- Keep the `WorkspaceCommand` enum in [workspace.rs](src/workspace.rs). Define payloads and nested actions in the [domain modules](src/workspace/) and re-export them through the same facade. A check limited to the facade missed untyped payloads after a move. The [boundary tests](../../.github/quality/boundaries.test.ts) check both locations. For a move, run `moon run protocol:check-bindings` and expect no generated diff.

- A change in wording could hide a Whiteboard conflict or replace a draft warning. Give recoverable [viewer failures](src/workspace/viewer.rs) a stable code at the Rust source and keep the display message for older clients. Only match text when the host omits the code. Check a reworded failure and an unknown code with familiar text in the [transport tests](../client/src/transport/transport.test.ts).

- Define file queries, Git actions and terminal commands in [commands.rs](src/workspace/commands.rs). Use the generated types in viewers and exercise malformed payloads through the server socket.

- The server derives each viewer's role from its credentials. Paired devices negotiate `PHONE_PROTOCOL_VERSION` on a separate listener. Only the owner can issue a `pairWorkspace` invitation. A regular `pair` invitation always grants companion access. Test both [companion](../../apps/server/tests/integration/pairing/phones.test.ts) and [workspace](../../apps/server/tests/integration/pairing/phones-workspace.test.ts) connections.
- Linked hosts negotiate `HOST_PROTOCOL_VERSION` and can run different releases. Raise it when a change to `HostRequest`, `HostReply` or a list would confuse the other side. A new optional field needs no change. `HostThread` names every field that another host may see. Its optional `failed` flag marks a failed turn without exposing error details. Older hosts omit it.
- A browser cookie can change in another tab. Compare the device ID and capabilities in the first `remoteAccess` snapshot on reconnect before resending a draft. Never accept grants from a handshake or infer them from screen size.
- A missing section keeps the previous value. A null thread removes it. Changed row indices refer to the new history window. Check the [server patches](../../apps/server/src/runtime/viewers/snapshots.rs) against [reconnect](../client/src/transport/transport.test.ts) and [phone history](../../apps/server/tests/integration/pairing/phone-history.test.ts) when changing the envelope.
- Keep `PROFILE_VENDOR` and `PROFILE_NAME` stable across launchers. Changing either can open a second, empty profile.
- Change a message by adding to it. Renaming or retyping a field breaks clients that have not updated. Bump `PROTOCOL_VERSION` for a breaking change.
- For Delete or Archive, request `threadImpact` when the dialog opens. Set `archive: true` for Archive. Send the original `review` with `deleteThread` or `setArchived`. The [server](../../apps/server/src/runtime/conversations/removal.rs) rejects missing or stale reviews before changing history. Restore needs no review. Check [direct callers](../../apps/desktop/tests/packaged-startup.test.ts) as well as [delayed viewer updates](../../e2e/conversations/removal.spec.ts).
- For settlement, request `threadImpact` with `settle: true` and return its settlement revision alongside the thread organization revision in `setOrganization`. The [server](../../apps/server/src/runtime/conversations/settlement.rs) rechecks the family, tasks, pull requests and local refs. A stale review must never authorize a changed warning. Reopening and snoozing use the organization revision alone. A title change invalidates that revision even if another thread takes the old name. Keep the reviewed ID and revision until the user reviews the change. In the [custom snooze journey](../../e2e/conversations/snooze.spec.ts), delay updates through submission and verify the wake time on a second device.
- [Project tasks](src/workspace/viewer.rs) use two revisions. A viewer update invalidates an open graph, while each edit must carry the revision from the last project read. Keep task lists, dependency links and host measurements out of sidebar updates. A saved subthread carries its originating `manualTaskId` so the board can offer **Continue** without another read. Publish the child before replying to `draftTask` so selection sees it. Check concurrent creation and replay in the [draft tests](../../apps/server/tests/integration/conversations/manual-drafts.test.ts). Verify stale writes and caller scope in the [delegation tests](../../apps/server/tests/integration/agents/delegation.test.ts).
- Only a single-turn `ThreadProfile` reply may include `toolTitles`, keyed by decimal transcript position. Clients can fall back to the activity category when a title is missing. Keep this display data out of the `ProfileTurn` and `ProfileSpan` records used for storage and backup.
- After any change here, run `moon run protocol:gen` and commit the regenerated bindings with the Rust source. CI fails on stale bindings.
- Use named, generated commands. Distinguish omitted, cleared and replaced fields, request an explicit target state for shared flags, and give deletion its own command. See [Shared state](../../AGENTS.md#shared-state).
- [Workspace replies and terminal events](src/workspace/commands.rs) use the same generated contract as their requests. A handwritten client union could silently diverge from a JSON response. Preserve the flat page tag, omitted optional fields and untagged terminal events. Run `moon run protocol:test server:integration-workspace` and inspect the generated types.
- Let the command determine its [reply](../client/src/platform/replies.ts). A caller-supplied result type once allowed incompatible payloads to compile. Return the typed result from the handler and serialize only the payload at the socket. Add a compile check and assert the actual JSON, including omitted fields and nulls. Match the CLI command before decoding its reply because different operations can return the same fields.
- After changing a command, search for old senders in both clients, fixtures, stories and tests.
- Permission details can include tool output and locations even when input is missing. Preserve `hasInput` from the merged tool call. An absent flag means the host cannot confirm the input. The [watch integration tests](../../apps/mobile/tests/integration/watch.test.ts) cover both an actual request and output that looks like one.
- A quota failure can arrive before the ACP v2 receipt or in an idle update after it. Only the first confirms rejection. Keep the optional reset time in Unix milliseconds and exclude provider error payloads.

## Related docs

- [Architecture and storage](../../DEVELOPMENT.md#architecture-and-storage)
- [Before merging](../../AGENTS.md#before-merging)

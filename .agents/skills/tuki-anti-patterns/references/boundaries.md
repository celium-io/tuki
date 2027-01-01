# Boundaries and security

Follow one input from an untrusted viewer or agent through the typed command to the privileged effect. Use fictional data in disposable fixtures. Check [validation](#contracts), [access](#authority) and [interpretation](#data-handling) separately.

## Contracts

### Type assertions as validation

A cast turns raw JSON into a command without checking its shape or limits. Parse at ingress and pass a typed value inward. Send malformed terminal dimensions and a valid neighbor through the [real socket](../../../../apps/server/tests/integration/workspace/workspace.test.ts). Verify the terminal state. [TypeScript assertions](https://www.typescriptlang.org/docs/handbook/2/everyday-types.html) · [OWASP input validation](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)

### Parallel, drifting schemas

A second handwritten command model accepts a payload that the other process rejects. Define the variant in the [protocol](../../../../libs/protocol/README.md#rules-and-pitfalls), regenerate bindings and compare an independently specified frame with both ends. Allow harmless response extensions where compatible. Reject unknown privileged operations. [Duplicated knowledge](https://media.pragprog.com/titles/tpp20/dry.pdf) · [Tolerant reader](https://martinfowler.com/bliki/TolerantReader.html)

### Ambiguous patches and impossible states

A nullable value means both unchanged and removed, or flags allow success alongside failure. Encode the legal alternatives explicitly. In [shared state](../../../../apps/server/tests/integration/conversations/shared-state.test.ts), compare omission, clear and replacement after a coalesced change. Preserve the untouched neighbor. [Discriminated unions](https://www.typescriptlang.org/docs/handbook/2/narrowing.html) · [Avoiding contradictions](https://react.dev/learn/choosing-the-state-structure)

### Panic on recoverable input

A missing file, invalid record or disconnected peer reaches an unconditional unwrap. Return an error with safe context. Preserve the original bytes and retry opening the profile in [startup recovery](../../../../apps/desktop/tests/startup/recovery.spec.ts). Reserve assertions for proven internal invariants. [Rust error decisions](https://doc.rust-lang.org/book/ch09-03-to-panic-or-not-to-panic.html) · [Input validation](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)

## Authority

### Client-only enforcement

Hiding a desktop control or disabling it on a small screen is the only access check. Enforce permission in Rust for each operation. Send the same [workspace request](../../../../apps/server/tests/integration/pairing/phones-workspace.test.ts) from an authorized and a restricted viewer and compare state. [CWE-602](https://cwe.mitre.org/data/definitions/602.html) · [OWASP authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)

### Broken object authorization

A valid ID is treated as proof that the caller owns the target. Resolve the object within the allowed session and project. Substitute a neighboring item's ID and reorder attachments in [thread actions](../../../../apps/server/tests/integration/conversations/thread-actions.test.ts). Check both items and stored bytes. [CWE-639](https://cwe.mitre.org/data/definitions/639.html) · [Access checks](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)

### Ambient authority and stale grants

A tool uses viewer privileges, or a connection keeps permission after revocation. Check the caller, session, mode and revision at the entry point. In [agent tools](../../../../apps/server/tests/integration/agents/agent-tools.test.ts), race the first settings report, revocation and a delayed request. Confirm no unauthorized write. [WebSocket authorization](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html) · [Least privilege](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)

### Check then act

A reviewed branch, file or checkout can change during asynchronous work. Bind confirmation to the reviewed identity and content. Revalidate at the point of mutation and use an atomic operation where possible. Change the checkout during [worktree review](../../../../apps/server/tests/integration/projects/worktrees.test.ts) and verify refusal. [CWE-367](https://cwe.mitre.org/data/definitions/367.html) · [Optimistic locking](https://martinfowler.com/eaaCatalog/optimisticOfflineLock.html)

## Data handling

### Path traversal and link escape

A string prefix check accepts a sibling path or a link outside the project. Resolve against the permitted root and constrain the actual open, including links and replacement races. Check both normal files and junctions in [workspace access](../../../../apps/server/tests/integration/workspace/workspace.test.ts). [CWE-22](https://cwe.mitre.org/data/definitions/22.html) · [CWE-59](https://cwe.mitre.org/data/definitions/59.html)

### Command injection and option confusion

A Git helper interpolates a path into a shell command or lets a filename become an option. Use an executable and argument array, validate options and request literal path handling. Verify that [staging](../../../../apps/server/tests/integration/workspace/workspace.test.ts) affects exactly one intended file. [OWASP command defense](https://cheatsheetseries.owasp.org/cheatsheets/OS_Command_Injection_Defense_Cheat_Sheet.html) · [CWE-78](https://cwe.mitre.org/data/definitions/78.html)

### SQL injection

A filter interpolates untrusted text into a query. Bind values and map selectable identifiers to fixed alternatives. In [SQLite record tests](../../../../apps/server/src/storage/sqlite/apps/tests/records.rs), filter for a name containing a quote, reject an unknown sort field and verify the returned row IDs. [Parameterized queries](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html) · [CWE-89](https://cwe.mitre.org/data/definitions/89.html)

### Untrusted markup and privileged navigation

Rendered agent text can create active HTML or open an unapproved URL scheme. Prefer text rendering, sanitize rich content in context and validate destinations at the shell boundary. Extend [link tests](../../../../libs/client/src/chat/prompt-tools.test.ts) and confirm the rendered action cannot launch a rejected destination. [OWASP XSS prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html) · [Electron security](https://www.electronjs.org/docs/latest/tutorial/security)

### Sensitive data propagation

Raw errors, terminal output or login details flow into logs, snapshots or persisted history. Construct safe fields before fan-out. Use a synthetic marker in [account tests](../../../../apps/server/tests/integration/agents/account.test.ts), check a second viewer and reopen the profile. Never capture a real login. [OWASP logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) · [CWE-532](https://cwe.mitre.org/data/definitions/532.html)

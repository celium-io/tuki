# Design and abstraction

Start with the change a caller needs. Check [ownership](#ownership) if a single decision crosses modules and [interfaces](#interfaces) if callers need to know the implementation.

## Sharing code

### Coincidental abstraction

A shared helper grows exceptions every time one caller changes. Write down the two rules separately, inline caller-specific steps and repeat the change. In [phone history](../../../../apps/server/tests/integration/pairing/phone-history.test.ts), change the page size on paper. Would this also change a continuation prompt? If so, separate those limits. [Wrong abstraction](https://sandimetz.com/blog/2016/1/20/the-wrong-abstraction) · [AHA programming](https://kentcdodds.com/blog/aha-programming)

### Duplicated knowledge

Two different expressions decide whether the same queue edit is legal. Remove a stale item through each caller and compare the surviving IDs in [shared state](../../../../apps/server/tests/integration/conversations/shared-state.test.ts). Put the decision on the conversation. Independent authorization checks and test oracles serve different purposes. [DRY](https://media.pragprog.com/titles/tpp20/dry.pdf) · [Duplicate code](https://refactoring.guru/smells/duplicate-code)

### Speculative generality

A registry, generic base or extension point has one concrete use and no present variation. Try removing it and trace the [real command](../../../../libs/protocol/src/workspace.rs). Keep a seam when it isolates an existing platform, failure mode or test dependency. [YAGNI](https://martinfowler.com/bliki/Yagni.html) · [Speculative generality](https://refactoring.guru/smells/speculative-generality)

### Dead code and obsolete compatibility paths

An old sender, ignored option or fallback survives a migration. Search stored records, wire fixtures, package exports and scripts before deletion. Load an old profile and check [restore](../../../../apps/server/tests/integration/workspace/backup.test.ts). A supported reader for old data still has a caller. [Dead code](https://refactoring.guru/smells/dead-code) · [Tolerant reader](https://martinfowler.com/bliki/TolerantReader.html)

### Unrelated refactoring

An isolated fix also renames modules and changes behavior elsewhere. Try explaining which failing check requires each edit. Keep necessary preparation reviewable, preserve behavior at each step and follow [completion review](../../../../AGENTS.md#completion-review). [Small changes](https://google.github.io/eng-practices/review/developer/small-cls.html) · [Opportunistic refactoring](https://martinfowler.com/bliki/OpportunisticRefactoring.html)

## Ownership

### God object and divergent change

One module changes for unrelated reasons such as socket framing, scheduling and persistence. Group decisions by the state they protect. Compare the proposed split with [server responsibilities](../../../../apps/server/README.md#layout). Keep one runtime and preserve atomic writes. [Large class](https://refactoring.guru/smells/large-class) · [Divergent change](https://refactoring.guru/smells/divergent-change)

### Shotgun surgery

Changing one rule requires synchronized fixes in several handlers. Trace one new [command variant](../../../../libs/protocol/README.md#rules-and-pitfalls). Centralize its semantics and generate mechanical bindings. Separate checks of its serialized shape are useful independent evidence. [Shotgun surgery](https://refactoring.guru/smells/shotgun-surgery) · [DRY](https://media.pragprog.com/titles/tpp20/dry.pdf)

### Long method with mixed responsibilities

A reviewer must track intermediate flags across parsing, authorization, mutation and notification. Extract a named decision with explicit inputs. Keep ordering visible and verify a failed save in [save failures](../../../../apps/server/tests/integration/conversations/save-failure.test.ts). Line count alone says little about a straight sequence. [Long method](https://refactoring.guru/smells/long-method) · [Reviewing complexity](https://google.github.io/eng-practices/review/reviewer/looking-for.html)

### Feature envy and anemic domain logic

A viewer reads conversation fields, decides whether a prompt may run and writes several fields back. Move the transition to the conversation. Keep transport records plain. Check [queue behavior](../../../../apps/server/tests/integration/conversations/queue.test.ts) with the viewer disconnected. [Feature envy](https://refactoring.guru/smells/feature-envy) · [Tell, don't ask](https://martinfowler.com/bliki/TellDontAsk.html)

### Hidden global dependencies

A helper silently reads the current viewer, global profile or singleton service. Pass the dependency at the owning boundary. Interleave two [independent profiles](../../../../apps/server/tests/integration/workspace/profile.test.ts) and check which receives the write. A process-wide immutable constant needs no such ceremony. [Dependency injection and service location](https://martinfowler.com/articles/injection.html) · [Test isolation](https://martinfowler.com/articles/nonDeterminism.html)

### Cyclic dependencies and boundary leaks

An application imports a sibling's implementation or a library reaches back into its caller. Trace the reverse edge, move the contract to its owner and test independent builds with [boundary checks](../../../../.github/quality/boundaries.test.ts). A public adapter can legitimately translate representations. [Inappropriate intimacy](https://refactoring.guru/smells/inappropriate-intimacy) · [Bounded contexts](https://martinfowler.com/bliki/BoundedContext.html)

### Message chains and leaky abstractions

A component reaches through a transport to private socket fields or assumes a write means durable delivery. Expose the outcome the caller can actually know. Drop a reply in [prompt recovery](../../../../apps/server/tests/integration/conversations/prompt-recovery.test.ts) and verify uncertainty remains visible. [Message chains](https://refactoring.guru/smells/message-chains) · [Leaky abstractions](https://www.joelonsoftware.com/2002/11/11/the-law-of-leaky-abstractions/)

## Interfaces

### Middle man

A wrapper forwards every argument and result unchanged. Inline it and compare callers against [public package boundaries](../../../../AGENTS.md#application-boundaries). Keep wrappers that enforce access, translate errors, stabilize an export or isolate platform code. [Middle man](https://refactoring.guru/smells/middle-man) · [Speculative generality](https://refactoring.guru/smells/speculative-generality)

### Flag arguments and boolean blindness

A call with several positional booleans hides which operation it performs. Give distinct operations names or a tagged variant. A named target such as an explicit archived state can make retries safe. Repeat it in [thread actions](../../../../apps/server/tests/integration/conversations/thread-actions.test.ts). [Flag arguments](https://martinfowler.com/bliki/FlagArgument.html) · [Discriminated unions](https://www.typescriptlang.org/docs/handbook/2/narrowing.html)

### Primitive obsession

Identically typed strings let a thread ID stand in for an attachment ID. Use a validated domain type where the distinction matters. Send a well-formed ID from another thread through [thread actions](../../../../apps/server/tests/integration/conversations/thread-actions.test.ts) to check ownership too. [Primitive obsession](https://refactoring.guru/smells/primitive-obsession) · [Input validation](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)

### Data clumps and long parameter lists

A session ID, grant and revision travel together but one is easy to omit. Group values with one lifetime. Keep unrelated dependencies visible. Change the revision alone in [agent tool tests](../../../../apps/server/tests/integration/agents/agent-tools.test.ts) and expect denial. [Data clumps](https://refactoring.guru/smells/data-clumps) · [Long parameter list](https://refactoring.guru/smells/long-parameter-list)

### Repeated type switches

Adding a variant requires hunting through loosely related string comparisons. Parse once and use an exhaustive match at each distinct decision point. Add a variant mentally and locate every missed case via [protocol checks](../../../../libs/protocol/README.md#common-tasks). Separate authorization and dispatch matches can be appropriate. [Switch statements](https://refactoring.guru/smells/switch-statements) · [Exhaustiveness checking](https://www.typescriptlang.org/docs/handbook/2/narrowing.html)

### Comments that explain around broken structure

An inline paragraph translates a dense condition into a business rule. Name the condition and test both outcomes at the [observable boundary](../../../../AGENTS.md#test-the-effect-of-an-action). Retain rationale for surprising ordering, compatibility and safety constraints. [Comments as a smell](https://refactoring.guru/smells/comments) · [Reviewing comments](https://google.github.io/eng-practices/review/reviewer/looking-for.html)

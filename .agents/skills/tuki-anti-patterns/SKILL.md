---
name: tuki-anti-patterns
description: Diagnose code smells and anti-patterns in Tuki designs, diffs and tests. Use for refactoring, duplication and abstraction decisions, or reviews of ownership, reliability, client performance and test quality.
---

# Review Tuki anti-patterns

Start with the requested behavior and the diff. A [code smell](https://martinfowler.com/bliki/CodeSmell.html) is a reason to investigate. Report a finding only when you can explain a failure or show which independent changes the design forces together.

## Choose a reference

Read the relevant section. Each entry pairs a symptom and remedy with a local check and two public readings. The readings explain the general mechanism or trade-off. The [project rules](../../../AGENTS.md) define Tuki's constraints.

- [Design and abstraction](references/design.md) covers coincidental abstraction, duplicated rules, speculative code, coupling, responsibilities and APIs.
- [Boundaries and security](references/boundaries.md) covers typed commands, validation, permissions, sensitive data, files and interpreters.
- [Reliability and performance](references/reliability.md) covers concurrency, persistence, retries, load, caching and Rust ownership.
- [React and interaction](references/client.md) covers state, effects, identity, rendering, keyboard access and large transcripts.
- [Tests and delivery](references/testing.md) covers false positives, test doubles, timing, isolation, coverage and build inputs.

## Decide whether to share code

Ask what would cause each caller to change. Try a real change to one caller and trace the consequences for the other.

- **Same shape, independent decisions.** Phone history and continuation both read recent entries. In the [10,000-entry regression](../../../apps/server/tests/integration/pairing/phones-workspace.test.ts), the phone receives the last 100 entries while the child draft includes “Update 9800” and excludes a hidden thought. A shared “take the last 100” helper would lose context. Keep [paging](../../../apps/server/tests/integration/pairing/phone-history.test.ts) separate from the [visible text budget](../../../apps/server/src/runtime/conversations/continuation.rs).
- **Different callers, one rule.** A viewer and an agent tool can both edit a queue. Each checks its own authority. Share the conversation transition that checks the target ID and expected revision. Race removal against a newer edit. Check the surviving item and next prompt in [shared state](../../../apps/server/tests/integration/conversations/shared-state.test.ts) and [queue tests](../../../apps/server/tests/integration/conversations/queue.test.ts).

If a shared helper has accumulated caller-specific branches, characterize both paths, inline the divergent parts and extract only the remaining common rule. Compare [Metz on unwinding an abstraction](https://sandimetz.com/blog/2016/1/20/the-wrong-abstraction) with [Hunt and Thomas on duplicated knowledge](https://media.pragprog.com/titles/tpp20/dry.pdf).

## Check and report

1. Identify the state owner, the real caller and the smallest counterexample. Inspect callers and tests for a legitimate exception, such as a compatibility adapter or an independently computed test expectation.
2. Trace the effect through the relevant boundaries. Reproduce a runtime claim or show the specific edits needed for a maintenance claim. Measure a performance claim on the same workload before and after.
3. Lead with the location, trigger and consequence. Give the smallest correction and the check that would catch a regression. Combine symptoms with one cause. Separate unverified risks from findings. A review can have no findings.
4. For a fix, follow the [quality skill](../tuki-quality/SKILL.md) and [project context review](../../../AGENTS.md#project-context-review). For a read-only review, report gaps without editing files. Keep unrelated cleanup outside the change.

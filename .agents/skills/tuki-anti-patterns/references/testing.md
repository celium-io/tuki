# Tests and delivery

Ask what would still pass if the action were skipped, sent twice, applied to a neighbor or rejected. Use the [quality skill](../../tuki-quality/SKILL.md) to choose a focused run and interpret failures.

## False confidence

### Acknowledgement-only assertions

A test stops at a success response, toast or button disappearance. Read the result from another viewer or after restart. Check an unchanged neighbor. In [thread actions](../../../../apps/server/tests/integration/conversations/thread-actions.test.ts), verify the remaining attachment's identity and bytes. [Behavior tests](https://testing.googleblog.com/2013/08/testing-on-toilet-test-behavior-not.html) · [User-visible checks](https://playwright.dev/docs/best-practices)

### Circular test oracle

The test computes its expected frame with the production serializer. A renamed field breaks both sides together. Specify a literal independent example and a malformed neighbor in [wire properties](../../../../apps/server/tests/integration/workspace/wire-properties.test.ts). Change the serializer and require a failure at the intended assertion. [Google unit testing](https://abseil.io/resources/swe-book/html/ch12.html) · [Change detectors](https://testing.googleblog.com/2015/01/testing-on-toilet-change-detector-tests.html)

### Implementation coupling and brittle snapshots

A harmless helper rename, CSS change or unrelated field breaks a broad snapshot. Assert the meaningful contract and scope any snapshot to deliberately reviewed output. In [thread menus](../../../../apps/desktop/tests/conversations/threads.spec.ts), compare accessible actions and focus after dismissal. [Change detectors](https://testing.googleblog.com/2015/01/testing-on-toilet-change-detector-tests.html) · [Testing Library principles](https://testing-library.com/docs/guiding-principles/)

### Overmocking

The fake accepts commands the real receiver refuses, or only a mock call proves success. Keep controlled sockets for precise ordering. Also send raw frames through the [real socket](../../../../apps/server/tests/integration/workspace/workspace.test.ts) and confirm a state change. [Test fidelity](https://testing.googleblog.com/2024/02/increase-test-fidelity-by-avoiding-mocks.html) · [Test doubles](https://abseil.io/resources/swe-book/html/ch13.html)

### Coverage as the goal

A branch runs but removing its effect leaves tests green. Make a narrow mutation, verify a passing baseline and inspect the failure for the intended assertion. A timeout or compile failure proves little. Follow the [mutation procedure](../../tuki-quality/SKILL.md#4-add-a-mutation-case). [Coverage limitations](https://martinfowler.com/bliki/TestCoverage.html) · [Mutation testing](https://pitest.org/quickstart/basic_concepts/)

### End-to-end tests for every permutation

A small parsing rule needs a browser, server and agent for every case. Exercise combinations beside the owner, then keep the real boundary and a representative journey. Compare [test ownership](../../../../AGENTS.md#test-ownership) with what each failure actually localizes. [Test pyramid](https://martinfowler.com/articles/practical-test-pyramid.html) · [Google testing overview](https://abseil.io/resources/swe-book/html/ch11.html)

## Nondeterminism

### Sleeps and stale observations

A fixed delay sometimes passes because a previous answer is still visible. Capture a baseline and wait for a new matching payload or state transition. Hold and release the reply explicitly when testing races in [prompt tests](../../../../apps/server/tests/integration/conversations/prompt.test.ts). [Asynchronous tests](https://martinfowler.com/articles/nonDeterminism.html) · [Playwright assertions](https://playwright.dev/docs/best-practices)

### Order-dependent fixtures

A test inherits an open viewer, selection or pending suggestion. Create an isolated profile and project, start helpers explicitly and stop only owned processes. Run the case alone and after another test using the [fixture guide](../../../../e2e/README.md#keep-setup-reproducible). [Isolation](https://playwright.dev/docs/best-practices) · [Hermetic tests](https://bazel.build/reference/test-encyclopedia)

### Brittle selectors

A positional or styling selector clicks the wrong row after reorder. Scope by the item's identity, then locate the action by role and accessible name. In [queue controls](../../../../apps/desktop/tests/conversations/queue.spec.ts), reorder the rows and verify the editor starts with the intended text. [Locator guidance](https://playwright.dev/docs/best-practices) · [Query priority](https://testing-library.com/docs/queries/about/)

## Build and CI

### Undeclared inputs and stale cache hits

A guide or fixture changes but a cached task still passes. Inspect resolved inputs, change that file alone and verify the affected task runs. Remove the input in a [planner fixture](../../../../.github/quality/plan.test.ts) and check conservative fallback, including a mixed diff. [Moon tasks](https://moonrepo.dev/docs/concepts/task) · [Hermetic builds](https://bazel.build/basics/hermeticity)

### Caching nondeterministic results

Timing, external state or a live integration affects output without changing the key. Keep these checks fresh. For eligible reuse, change an input, force a failure and verify a later run cannot restore old success. Follow [resuming checks](../../../../DEVELOPMENT.md#resuming-checks). [Remote caching](https://bazel.build/remote/caching) · [Test environment](https://bazel.build/reference/test-encyclopedia)

### Overprivileged workflows

A check that only reads code inherits release privileges, or untrusted event text becomes shell syntax. Scope permissions per job, separate publishing and pass data as data. Inspect the resolved job and extend [workflow tests](../../../../.github/quality/repository/workflows.test.ts) with an unsafe fixture. [GitHub secure use](https://docs.github.com/en/actions/reference/security/secure-use) · [Command defense](https://cheatsheetseries.owasp.org/cheatsheets/OS_Command_Injection_Defense_Cheat_Sheet.html)

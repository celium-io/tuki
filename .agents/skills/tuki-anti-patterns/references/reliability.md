# Reliability and performance

Draw the order of events for two callers. Mark the last point where a write can safely fail, the first point where it can have taken effect and who can still see its result. For slow paths, measure [work per request](#load-and-cost) and total work under fan-out.

## State and concurrency

### Lost updates

Two viewers read one revision and blindly replace each other's edits. Compare the expected revision or draft at commit time and reject conflicts. Hold a reply while another viewer types in [diff comments](../../../../apps/server/tests/integration/conversations/diff-comments.test.ts). Verify both the saved draft and unsent local text. [Optimistic locking](https://martinfowler.com/eaaCatalog/optimisticOfflineLock.html) · [CWE-362](https://cwe.mitre.org/data/definitions/362.html)

### Stale asynchronous completion

A late reply clears a newer draft or updates the wrong selection. Associate completion with the original edit and connection generation. In [transport tests](../../../../libs/client/src/transport/transport.test.ts), switch threads and reconnect before releasing the old acknowledgement. Check the first new subscription too. [Effect races](https://react.dev/reference/react/useEffect) · [Concurrent access](https://cwe.mitre.org/data/definitions/362.html)

### Mutable list positions as identities

A second removal uses an old index after a neighbor shifts. Resolve by stable ID and verify ownership and liveness. Have two [viewers](../../../../apps/server/tests/integration/conversations/shared-state.test.ts) remove the same item, then inspect the next prompt at the adapter. [List identity](https://react.dev/learn/rendering-lists) · [Object authorization](https://cwe.mitre.org/data/definitions/639.html)

### Partial commits

The history is written but queue removal or metadata fails. Define one transaction around related records. Fail a write midway through a [SQLite batch](../../../../apps/server/src/storage/sqlite/profile/tests.rs), reopen and verify every related value is old or every value is new. [SQLite transactions](https://www.sqlite.org/transactional.html) · [Unit of work](https://martinfowler.com/eaaCatalog/unitOfWork.html)

### Swallowed errors and false success

A failed save gets logged while viewers see success. Propagate a typed outcome and retain unsaved work. Fail the draft, partial answer and final write separately in [save failures](../../../../apps/server/tests/integration/conversations/save-failure.test.ts). Check both viewers leave busy state and verify recovery after restart. [Unchecked results](https://cwe.mitre.org/data/definitions/252.html) · [Recoverable errors](https://doc.rust-lang.org/book/ch09-03-to-panic-or-not-to-panic.html)

### Holding a lock across slow work

A disk read or network wait stalls unrelated sessions. Copy the minimal inputs under the lock, release it, then recheck generation and preserve write order on return. Delay one operation in [concurrent viewer tests](../../../../apps/server/tests/integration/workspace/workspace-load.test.ts) and require another viewer to progress. [Tokio shared state](https://tokio.rs/tokio/tutorial/shared-state) · [Synchronous I/O](https://learn.microsoft.com/en-us/azure/architecture/antipatterns/synchronous-io/)

### Blocking the async executor

CPU-heavy parsing or synchronous I/O occupies a runtime worker even after locks are released. Measure unrelated request latency in [workspace load](../../../../apps/server/tests/integration/workspace/workspace-load.test.ts). Move proven blocking work to an appropriate bounded executor. Plan cancellation separately for work already running. [Tokio blocking tasks](https://docs.rs/tokio/latest/tokio/task/fn.spawn_blocking.html) · [Cascading failures](https://sre.google/sre-book/addressing-cascading-failures/)

## Delivery

### Blind replay after a timeout

A lost response looks like a rejected prompt. Distinguish rejection from uncertain delivery. Retry only a safe replacement or a deduplicated operation with the original identity. Drop request and reply separately in [prompt recovery](../../../../apps/server/tests/integration/conversations/prompt-recovery.test.ts) and count adapter prompts after reconnect. [Idempotent APIs](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-apis/) · [Retry safety](https://learn.microsoft.com/en-us/azure/architecture/patterns/retry)

### Retry storms

Every layer retries immediately and multiplies load during an outage. Assign retries to one owner, limit attempts and total time, back off with jitter and stop on permanent failures. Count requests from several [reconnecting clients](../../../../libs/client/src/transport/transport.test.ts) during an outage and after recovery. [AWS timeouts and jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) · [Azure retry storm](https://learn.microsoft.com/en-us/azure/architecture/antipatterns/retry-storm/)

### Unbounded buffering

Output outpaces a socket or worker. Cap bytes and outstanding work, apply backpressure and coalesce only replaceable state. Stall one viewer in [workspace load](../../../../apps/server/tests/integration/workspace/workspace-load.test.ts). Check memory, independent progress and reconstruction without losing ordered events. [Tokio channels](https://tokio.rs/tokio/tutorial/channels) · [WebSocket backpressure](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket)

## Load and cost

### Chatty I/O and N+1 queries

One list triggers a query or socket request per row. Count calls at two list sizes. Reuse a snapshot or batch the remaining reads. Check [summary queries](../../../../apps/server/src/storage/sqlite/profile/tests.rs) avoid loading individual timelines and still respect access boundaries. [Chatty I/O](https://learn.microsoft.com/en-us/azure/architecture/antipatterns/chatty-io/) · [Extraneous fetching](https://learn.microsoft.com/en-us/azure/architecture/antipatterns/extraneous-fetching/)

### Overfetching and write amplification

Typing resends attachment bytes or opens a full transcript for a bounded result. Page history, project only needed fields and preserve omitted data on patch application. Measure bytes in [shared state](../../../../apps/server/tests/integration/conversations/shared-state.test.ts) with a large attachment and compare reconstructed state. [Extraneous fetching](https://learn.microsoft.com/en-us/azure/architecture/antipatterns/extraneous-fetching/) · [Resource consumption](https://cwe.mitre.org/data/definitions/400.html)

### Stale or incorrectly scoped cache

A cached summary survives an edit, host switch or permission change. Define the key, invalidation event and acceptable staleness. Try identical IDs on different hosts in [Home](../../../../apps/server/tests/integration/workspace/home.test.ts). Compare warm and cold reads and verify revocation. [Cache-aside consistency](https://learn.microsoft.com/en-us/azure/architecture/patterns/cache-aside) · [Authorization checks](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)

### Cloning to appease the borrow checker

A hot path copies an entire transcript just to move one field. Inspect ownership and allocation size. Borrow, move or share immutable data where appropriate. Measure [viewer fan-out](../../../../apps/server/tests/integration/workspace/workspace-load.test.ts) before and after. An owned snapshot that shortens a lock can be worth the copy. [Rust design patterns](https://rust-unofficial.github.io/patterns/anti_patterns/borrow_clone.html) · [Rust ownership](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html)

### Premature optimization

A new cache, custom equality check or split implementation lacks a measured bottleneck. Record a baseline with the [client workload](../../tuki-client/SKILL.md#evaluate-performance), repeat under the same conditions and check both latency and correctness. Remove complexity with no useful gain. [React profiling guidance](https://react.dev/reference/react/memo) · [Performance testing](https://learn.microsoft.com/en-us/azure/architecture/antipatterns/)

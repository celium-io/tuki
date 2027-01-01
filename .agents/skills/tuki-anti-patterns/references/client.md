# React and interaction

Use the [client skill](../../tuki-client/SKILL.md) for measurements and the [design skill](../../tuki-design/SKILL.md) for interaction expectations. Identify which state belongs to the server, the viewer and the mounted control before changing any of them.

## State and effects

### Mirrored props and redundant state

A second copy of the selected thread or visible count falls behind a patch. Store the ID and derive the value from current data. In [transport tests](../../../../libs/client/src/transport/transport.test.ts), replace a summary while the selection stays fixed. Keep unsaved local input distinct from server state. [State structure](https://react.dev/learn/choosing-the-state-structure) · [Derived values](https://react.dev/learn/you-might-not-need-an-effect)

### Mutation during render

Sorting a shared list in place changes another view, or rendering fires a command twice. Treat snapshots as immutable and put user actions in handlers. Render twice with the same input, assert unchanged ordering and count sends at the [adapter](../../../../apps/server/tests/integration/conversations/prompt.test.ts). [Component purity](https://react.dev/learn/keeping-components-pure) · [Event handling](https://react.dev/learn/you-might-not-need-an-effect)

### Effect chains

One effect copies data into state so another can decide whether to send. Derive display values during render and run user actions at the event. Reopen [Home](../../../../e2e/conversations/home.spec.ts) after draft creation. Verify reconnect cannot trigger another action. [Unnecessary effects](https://react.dev/learn/you-might-not-need-an-effect) · [Synchronization](https://react.dev/learn/synchronizing-with-effects)

### Stale closures

A suppressed dependency or a callback captured in a reused command group acts on the previous tab. Include reactive dependencies or restructure the effect. Change the active window before invoking the command in [transport tests](../../../../libs/client/src/transport/transport.test.ts). Verify the recipient. [Exhaustive dependencies](https://react.dev/reference/eslint-plugin-react-hooks/lints/exhaustive-deps) · [Removing dependencies](https://react.dev/learn/removing-effect-dependencies)

### Leaked subscriptions

Remount or reconnect adds another listener, timer or watch without releasing the old one. Pair each setup with cleanup. Exercise mount, cleanup and mount again, then verify one [watch subscription](../../../../libs/client/src/transport/transport.test.ts) and no post-close updates. [Effect lifecycle](https://react.dev/reference/react/useEffect) · [Synchronization cleanup](https://react.dev/learn/synchronizing-with-effects)

### Unstable keys and accidental remounts

A row index moves an editor to its neighbor, or a fresh component type resets it on every keystroke. Use stable item identity and deliberately reset on a change of owner. Reorder [queue rows](../../../../apps/desktop/tests/conversations/queue.spec.ts) and compare the focused editor, text and neighbor. [List keys](https://react.dev/learn/rendering-lists) · [State preservation](https://react.dev/learn/preserving-and-resetting-state)

## Rendering and access

### Memoization that hides stale behavior

A custom comparator ignores a changed callback or an unstable object defeats every cache hit. Profile commits and compare output and handlers after switching tabs. In [side tabs](../../../../e2e/conversations/side-tabs.spec.ts), type in the main chat and verify focus and the side link's destination. [Memo comparisons](https://react.dev/reference/react/memo) · [Memoized calculations](https://react.dev/reference/react/useMemo)

### Unbounded rendering

Every streamed token rebuilds all rows or search sees only mounted messages. Virtualize the visible range and keep full-history search independent. In the [10,000-message journey](../../../../e2e/conversations/transcript.spec.ts), check row count, typing latency, older hits and scroll position after reconnect. [Windowing](https://web.dev/articles/virtualize-long-lists-react-window) · [Long tasks](https://web.dev/articles/optimize-long-tasks)

### Selected thread in global settings

A settings page once changed the open conversation's permissions. Reusing its account dialog also exposed **Resume queue** and session provider controls. Keep live actions and failures in the thread. Pass only the account and a working directory to sign-in from Settings. Check the [account story](../../../../libs/client/src/preferences/AgentManagement.stories.tsx) with a paused queue.

Switching threads also changed the available default models, suggestion choices and selected project. Use account choices without live values, keep suggestion errors beside the affected thread and let users choose a project explicitly. Check [catalog replacement](../../../../libs/client/src/transport/transport.test.ts) and [project navigation](../../../../e2e/settings/project-display.spec.ts). Open Settings with a different thread and without a session. Verify the same choices, destination and saved defaults. [Settings guidance](https://developer.apple.com/design/human-interface-guidelines/settings)

### Layout-dependent permissions

An overflow menu drops a permitted action or grants it just because the window grew. Derive actions from capability and adapt their placement. Compare desktop, phone and narrow split with the same grant, then revoke it in [workspace tests](../../../../apps/server/tests/integration/pairing/phones-workspace.test.ts). [Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) · [Client enforcement](https://cwe.mitre.org/data/definitions/602.html)

### Mouse-only controls and lost focus

A clickable row lacks keyboard activation, a dismissed popup loses focus or focus follows an unrelated selection. Prefer native controls and restore focus to a surviving trigger. Exercise Tab, activation and Escape in [thread menus](../../../../apps/desktop/tests/conversations/threads.spec.ts), then type to verify the recipient. [WAI keyboard patterns](https://www.w3.org/WAI/ARIA/apg/practices/keyboard-interface/) · [ARIA limitations](https://www.w3.org/WAI/ARIA/apg/practices/read-me-first/)

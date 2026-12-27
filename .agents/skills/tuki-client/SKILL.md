---
name: tuki-client
description: Implement and review Tuki client changes across Electron, web, Android and iOS. Use for shared UI, transport, transcript performance, phone lifecycle and server view delivery.
---

# Tuki client changes

## Choose the owner

Start with the [shared client](../../../libs/client/README.md) and [shared state rules](../../../AGENTS.md#shared-state). Trace the action from the screen through the typed command, Rust authorization, durable change and resulting view. Keep one implementation of chat, composer, approvals, diffs and transport in `libs/client`. Adapt navigation to screen size. Keep native capabilities in the [mobile shell](../../../apps/mobile/README.md). A separate renderer needs a measured bottleneck, a comparison on the same device and explicit agreement on the trade-off.

Check actions on the smallest supported screen with touch and the keyboard visible. An agent can start between pressing and releasing Send. Keep background preparation quiet. Show queued-send progress above the composer after the user sends. The [phone test](../../../e2e/pairing/phone.spec.ts) holds startup open, checks that Send stays in place and verifies that pressing its original location queues the prompt for both viewers. Hide unavailable controls and enforce permissions in Rust. Check a rejected request through the socket. A hidden button cannot enforce access.

A view belongs to the [host](../../../libs/client/src/host/host.ts) around it. Read the host in the component and pass it to functions outside React. Reserve global store methods for fixtures. Keep each request, its error and dismissal on the same host. Suppressing every error while disconnected hid rejected actions after dismissal. Disconnect during a request, check the reconnect warning, dismiss it and verify that a new selection reports its failure on that host alone. Only the signed-in server can issue or handle notifications that carry a thread ID alone.

Switching hosts remounts the workspace. Mounting the terminal portal inside that workspace closed local shells on a switch. Keep the portal with the signed-in connection and check both earlier output and new input after returning. Hold a linked connection open while selecting another thread and verify the delayed reply cannot move the composer. A visible composer on another computer must not suppress a home alert. Check watch handoff with matching thread IDs and open a web link where the viewer can see it.

Reconnecting preserves a host. Pairing again needs a fresh host and connection because a delayed file read once followed the global platform to the replacement server. An offline start also left a saved selection and pending notification for the next pairing. In the [transport tests](../../../libs/client/src/transport/transport.test.ts), give both hosts the same thread ID and check the first handshake, selection commands and which socket receives the bytes.

Use `host.report` in UI callbacks. A rejected side chat used to overwrite the signed-in host's error. Give each host a separate request spy in the [thread details story](../../../libs/client/src/app/SidePanel.stories.tsx) and verify the recipient and both errors. Scope whole saved records by host too. Disabling the profiler once erased other hosts' timelines during cleanup. Clear saved panel tabs on fresh pairing because restoring a side chat also subscribes to it.

Storybook configures agents on the local host only. A second host with no configured agents lost the Agent row, and clicking New side chat moved focus in the empty details screenshot. Configure the story host with `setInstalled`, assert the displayed agent and return to the details tab before comparing the original screenshot.

Reserve direct connection status updates for the transport lifecycle. A pending terminal write used the same path and replaced the reconnect warning. Reject it alongside a thread action in the two-host test and check that neither action replays. Keep the side chat request and both error assertions in the [required story interactions](../../../apps/desktop/tests/story-states.ts). An unchanged screenshot cannot detect a command sent to the wrong host.

When binding a host to an action, check callbacks passed as props as well as direct calls. An unbound file preview callback shifted the filename into the HTML argument. Check the rendered heading in the [desktop workspace journey](../../../apps/desktop/tests/window/workspace.spec.ts). The offline preview label alone also appears for incorrect content.

Use the package entry points in the [client README](../../../libs/client/README.md#rules-and-pitfalls). The [boundary test](../../../.github/quality/boundaries.test.ts) checks imports, build dependencies and device-specific operations in the API. Keep native links, protected storage and desktop startup in the owning shell.

Before adding a read, check the initial view, patches and client store for the requested fields. A second activity query duplicated the phone’s live summaries. Use [activity](../../../libs/client/src/model/activity.ts) for counts and lists. Assert that refreshing them makes no server request. A display that needs one conversation selects it like any other viewer. A one-time preview of a second conversation needed its own permissions, revision checks and protocol fields, and disappeared once the watch became an ordinary viewer.

Before adding a command, trace the existing one through authorization and persistence. A watch reply needs to preserve the phone draft and attachments, while ordinary submission consumes them. Express that difference in the thread operation. Keep watch pairing, speech and screen limits in mobile. The [phone test](../../../apps/server/tests/integration/pairing/phones.test.ts) checks that sending beside a shared draft leaves it alone.

Code that runs while the phone sleeps cannot trust its timers or its socket. After a long sleep an overdue idle timer fires just as the next request arrives, and a dead connection still looks open. The [watch relay](../../../apps/mobile/watch.ts) asks the server for any answer before it sends something that is never repeated, and its hosts ignore the idle timer while a request is pending. Check a lost connection and a late request in the [relay tests](../../../apps/mobile/watch.test.ts). On a device, lock the phone, wait for two minutes and send from the watch.

Treat layout and available actions separately. A companion can review diffs. A paired browser workspace can also edit supported text files and use Git in the selected project. Terminal access requires a separate grant. Check controls, shortcuts and restored tabs against [platform capabilities](../../../libs/client/src/platform/platform.ts) or a real callback. Compare the [Phone Diff story](../../../libs/client/src/workspace/WorkspacePanel.stories.tsx) with the [paired workspace journey](../../../e2e/pairing/workspace.spec.ts).

Use generated workspace command types directly. When a field is malformed, test the real server using the raw request fixture. A client schema exercised only in a unit test cannot establish the behavior of the socket.

A rejected terminal resize or write leaves the shell running. Report the error and keep input enabled. Only a failed open or an actual exit should close the terminal. Verify a fresh write and output after a rejection in the controlled socket tests.

Keep feature workflows beside their screens and keep the socket focused on connection lifetime, pending commands and delivery. Shared timing controls belong to both automation screens. Import them from [timing](../../../libs/client/src/automation/timing/TimingFields.tsx) so opening the workflow editor does not load the scheduled tasks screen. Keep reviewed dialog targets stable and dismiss them when the viewer changes thread or agent.

## Choose the regression check

Raw tool envelopes and repeated Git headers once pushed the action below the approval viewport. Only summarize a host-tagged tool request. Keep unknown inputs visible and preserve the original detail. In the [display journey](../../../e2e/conversations/display.spec.ts), check the first changed line inside the card, expand the full patch, and verify that HTML stays inert. The scripted agent must use the session's working directory for project files because its process can start elsewhere.

An enabled approval once appeared to accept an offline tap because the reconnect banner suppressed the request error. Disable replies on the owning host while offline and distinguish a lost reply from a decision that never left. In the [phone tests](../../../e2e/pairing/phone.spec.ts), disconnect with an approval open, reconnect and answer from the other viewer. Check the agent's answer. A form can also scroll past a second question. Count a choice and its custom text together and verify the actual partial answer only after an explicit skip.

Disabling the focused button during a save can leave keyboard focus behind the dialog. Keep a focus target inside the dialog while its controls are disabled. In [Changed Plan](../../../libs/client/src/chat/PlanReview.stories.tsx), hold the save across a reorder, check focus and use Tab to reach the confirmation.

An unacknowledged draft replacement can replay over a saved comment after reconnect. Wait for the target thread's typing acknowledgement before appending plan feedback. In the [transport tests](../../../libs/client/src/transport/transport.test.ts), lose each reply in turn and verify that reconnect keeps the complete draft. A checklist can also change during this wait. Recheck the thread, draft and original steps immediately before sending. In the [plan stories](../../../libs/client/src/chat/PlanReview.stories.tsx), hold the save, switch threads or reorder steps and verify no append leaves the viewer. A progress update alone should still allow the append.

Restoring history strips provider session IDs. Keep child activity as readable text so a restored child plan cannot gain the main agent's comment buttons. Check the [backup round trip](../../../apps/server/src/runtime/backup.rs) with both owners. Include the restoration boundary in paired summaries so phones require the same confirmation for historical plans.

The plan can change after the client sends an append, even while the draft stays empty. Check the row version on the server for each new, unconfirmed quote. Recognize saved IDs first. In the two-viewer test, hold the append until another viewer changes the plan. A status change should succeed and a reorder should return the original quote for confirmation.

Closing review before the composer receives the saved draft lets the next keystroke replace the feedback. Publish the updated thread before acknowledging the append, even on a retry with no new notes. In the [two-viewer journey](../../../e2e/conversations/plan-comments.spec.ts), check the last draft delivered before the reply and type again as soon as the dialog closes.

A viewer can change an earlier copy of a quote after a save succeeds but before the reply arrives. Counting text matches then misses the new copy. Assign an ID to each local note and keep it through every retry, including changes to the batch. In [Lost Reply](../../../libs/client/src/chat/PlanReview.stories.tsx), check the IDs across a rejection and disconnection. Drop the actual reply in the [two-viewer test](../../../e2e/conversations/plan-comments.spec.ts) and verify the server leaves the edited draft intact.

Check what fits inside a scrolling control. A selected tab can pass a visibility assertion while clipped after a resize. Compare both edges with the strip in [side tabs](../../../e2e/conversations/side-tabs.spec.ts) and compare scroll width with client width in [sidebar activity](../../../e2e/conversations/sidebar-activity.spec.ts). Install the browser clock before mounting the client so idle-time assertions exercise its timers.

An idle session can be an import that disconnected without a local turn. Use the persisted turn marker when comparing agent activity with the local update time. Check [Home ordering](../../../libs/client/src/model/home.test.ts) and reopen the thread in [sidebar activity](../../../e2e/conversations/sidebar-activity.spec.ts).

Exercise address input in Chromium as well as Node. Their URL parsers disagreed about spaces in hostnames. Verify the field's validation message and a successful local navigation in [browser links](../../../e2e/browser/links.spec.ts).

The web type check rejected constructor parameter properties that passed the shared client check. Use explicit fields and assignments in shared classes. Run `moon run client:typecheck web:typecheck desktop:typecheck mobile:typecheck` to check the consuming shells.

In the command palette, Enter on a mode button also selected the highlighted command because the key reached the list handler. Stop Enter on the button and test keyboard activation with a selectable command present. Keep loading, empty and error announcements outside the listbox. A status inside the listbox failed the accessibility check. Run the [navigation stories](../../../libs/client/src/app/Shell.stories.tsx) through the built Storybook tests.

Keep non-React state in `src/model` and shell contracts in `src/platform`. Separate source roots once required every consumer to repeat three sets of globs. Use `libs/client/src` as the source root and keep existing package exports stable. Run the boundary tests and check the resolved Moon inputs and client test discovery after a move.

A parent story can exercise a dialog while the [component inventory](../../../apps/desktop/tests/story-coverage.test.ts) still misses its named export. Render each exported control directly in at least one story, for example its error and retry state. Keep the parent journey for navigation. Run both `moon run desktop:test` and `moon run desktop:test-storybook` to check the reference and the interaction.

One workspace story file mixed unrelated features because they used the same setup. Share [the setup and frame](../../../libs/client/.storybook/workspace.tsx) and keep stories with each feature. The access stories lost their layout when a neighboring page stopped loading their stylesheet. Import the feature styles directly in isolated stories and check the existing screenshots. Include both `.ts` and `.tsx` fixtures in CI selection. Preserve the existing title and export names when moving a story. Compare the IDs, names and titles in `storybook-static/index.json` before and after, then run the built interactions.

The built runner reloads the page between stories. A hidden host survived the reload and disappeared from the next phone story. Reset shared storage keys in the [preview setup](../../../libs/client/.storybook/preview.ts) before each story. Supply a platform for every mock host, including the one that receives notifications after a switch. Run **Hosts/Switcher** followed by **Workspace/Phone → Linked Computers** and verify the phone can find the previously hidden thread.

Follow [test ownership](../../../AGENTS.md#test-ownership). Keep unit tests beside the client module and stories beside the component. Group socket scenarios in `apps/server/tests/integration/<area>` and multi-viewer journeys in `e2e/<area>`.

For each changed shared UI flow, follow the [Storybook procedure](../../../DEVELOPMENT.md#storybook). Include private controls through their real caller. Use scripted platform responses to hold pending work and exercise failure, retry and success. A play assertion must check the visible outcome and any request target or payload. A component reference cannot show whether a destructive confirmation was accepted or only cancelled. Register critical outcomes in the [built state checks](../../../apps/desktop/tests/story-states.ts) and verify with `moon run desktop:test-storybook`. Keep separate end-to-end evidence for persistence, permissions and other viewers.

Run the affected checks on a disposable profile before and after the change. Use the same build mode, test data, device, refresh rate and connection conditions. Run from the repository root.

- For layout, streaming or search, run `moon run e2e:run -- transcript.spec.ts`. The [10,000-message exercise](../../../e2e/conversations/transcript.spec.ts) checks fewer than 80 mounted messages, paging without losing the reader, finding a hidden match, and typing during streaming after loading the full history. Keep row measurement keys stable during content-only edits. Defer syntax highlighting until the answer settles.
- For delivery, run `moon run server:integration-pairing`. The [history test](../../../apps/server/tests/integration/pairing/phone-history.test.ts) limits the first phone window to 100 entries and the fixture transcript to less than 20,000 bytes. Keep older pages viewer-local. Exercise large attachments separately. Find and Share deliberately request complete history.
- For inline attachments, check the file count and text on both clients after the paste and again after removal. The text can update before the sender receives the new file list. A second viewer can still show the original count. The [paste test](../../../e2e/conversations/suggestions.spec.ts) waits for both transitions before sending and checks the exact block order and bytes.
- For connection changes, run `moon run client:test` for the [controlled sockets](../../../libs/client/src/transport/transport.test.ts) and run `moon run e2e:run -- phone.spec.ts phone-background.spec.ts pairing/workspace.spec.ts`. Delay the old socket after resume, act from a second viewer and revoke a device. Only pending draft replacements may retry, and only for the same device and permissions. Verify the resulting chat after relaunch.
- For native changes, run `moon run mobile:test` and the affected local build, `moon run mobile:android` or `moon run mobile:ios`. Check pairing, protected storage, keyboard reachability, background return, cold launch and revocation on disposable devices. Simulator Keychain needs local ad hoc signing. Keep camera and push claims separate from scripted callback tests.

Keep virtual list padding in [WorkArea.tsx](../../../libs/client/src/app/WorkArea.tsx) in sync with the static transcript. Virtual rows are absolutely positioned, so changing only the stylesheet leaves the live top inset unchanged. Check reading position with a streaming reply, a focused message action and a long queue expanding above the composer.

A matching CSS viewport can produce different PNG dimensions after a device scale change. Compare decoded image sizes as well as the host’s page and viewport key. Keep captures private to the requesting viewer. In the [comparison journey](../../../e2e/browser/comparison.spec.ts), take another screenshot from a second window, navigate away and return, then check both reviewed images and the original draft after attachment. An inline capture alert once shrank the page until dismissal. Check the frame height during the error and retry without dismissing it. Keep the stream subscribed during width changes. Restarting the watch starts a first-frame capture that can hold the viewport lock through navigation.

## Keep React updates local

Keep direction local to the text. Use `dir="auto"` on free text and isolate names inside labels with `<bdi>`. The native textarea resolves direction per paragraph. A plain overlay with only `dir="auto"` can put the second line's highlights on the wrong side. Match its `unicode-bidi: plaintext` behavior and run the [mixed-direction journey](../../../e2e/conversations/direction.spec.ts) with Hebrew, English and Arabic. Keep code and the surrounding controls left to right.

Typing changes the selected thread. Streaming changes the entries array. Neither should redraw an unrelated conversation. Subscribe to the selected data and read the whole thread list only where it is displayed. Keep callbacks passed to memoized rows stable when their target is unchanged. A new file handler remounted Markdown links and lost keyboard focus. Run `moon run e2e:run -- side-tabs.spec.ts` to check a [focused link](../../../e2e/conversations/side-tabs.spec.ts) while another viewer edits the main draft.

Derive the active search match during render. Keep effects for subscriptions, cleanup and scrolling. Check the cost of the work an update triggers. Counting hooks misses a full transcript scan on every text patch. The [socket test](../../../libs/client/src/transport/transport.test.ts) checks that text edits reuse command groups and that window and tool changes rebuild them. The Application and Phone Conversation stories check unrelated updates.

The Files preview stays mounted during streaming. Scanning line endings on every render repeatedly read the whole file while the editor was closed. Cache the result by file text. To check it, leave a nearly 2 MiB CRLF file open and type during a scripted streaming turn. After the initial preview, the line-ending check should run again only when the content changes. The [workspace test](../../../e2e/pairing/workspace.spec.ts) checks that refreshing a file with corrected line endings enables editing.

## Evaluate performance

A small number of mounted messages can still contain thousands of syntax spans. Run [the interaction tests](../../../e2e/conversations/interaction.spec.ts) and measure opening a single 4,000-line code reply and typing after pasting 8,000 paths. Check the exact highlighted text inside the scrolling code block. Lowercasing can change the length of a word such as “İstanbul” and shift later matches even when the scroll position looks right. At 568 × 320, keep an approval, two queued prompts and a multiline draft open together and verify that Queue message stays in view.

For local input, target a visible response within 100 ms during streaming. For scrolling, target a frame per display refresh, about 16.7 ms at 60 Hz. Inspect slow frames as well as averages. See [Apple responsiveness guidance](https://developer.apple.com/documentation/xcode/improving-app-responsiveness) and [Android frame deadlines](https://developer.android.com/develop/ui/compose/performance/herobenchmark).

Record the workload, before and after results, slowest input, scroll timing, mounted rows, initial bytes and time to the latest visible message where relevant. Measure foreground reconnect through a fresh usable view. For native runtime changes check memory and battery on representative hardware when available. Report the device and build mode. Separate browser emulation, simulator and physical measurements. Disclose unavailable measurements and the remaining risk.

The paired browser test requires a sample for every keystroke, new output between edits, a worst input-to-next-frame time of at most 100 ms and a median scroll interval of at most 16.7 ms over 30 frames. Check the reported 95th percentile, worst frame and peak mounted rows. These are browser regression checks. Verify perceived latency and smoothness separately on a physical phone. Investigate regressions and repeat on the same setup. Explain any proposed budget change with measurements and obtain review before relaxing a limit.

Finish the [project context review](../../../AGENTS.md#project-context-review). Fold a confirmed, reusable lesson into the relevant step and link the regression test that protects it.

## Feature ownership

Shared browser state includes tabs from other viewers and agents. A new active tab alone cannot tell which window requested it. Reveal the panel on a successful local open or render reply. Check both the [socket cases](../../../libs/client/src/transport/transport.test.ts) and the [two-window journey](../../../e2e/browser/links.spec.ts) at phone width.

Keep socket lifecycle, draft acknowledgements and incoming patches in [transport](../../../libs/client/src/transport). Agent installation belongs to the agent feature. Put controls and styles used by two lazy screens in their shared feature directory. Loading one screen first can hide missing styles on the other. Run the built stories with each screen opened directly and compare the existing visual and accessibility baselines. Preserve the reviewed values for a settings operation and invalidate the dialog when the thread or agent changes.

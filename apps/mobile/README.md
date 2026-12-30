# Tuki mobile

The iOS and Android apps bundle the shared React client with Capacitor. The paired computer runs the agents and owns the workspace. The watch apps use SwiftUI on watchOS and Compose for Wear OS. They ask the phone over WatchConnectivity or the Wear OS Data Layer. The phone answers while it is locked and its app is closed.

## Where it fits

- **Depends on:** [client](../../libs/client/README.md) for screens and transport and [protocol](../../libs/protocol/README.md) for generated types.
- **Used by:** people connecting to their own Tuki host from a phone.

The native apps pair and connect directly to the [server](../server/README.md) over a secure WebSocket. They can run without the web host.

## Common tasks

Follow the [source setup](../../DEVELOPMENT.md#set-up). Run these commands from the repository root.

| Command | What it does |
| --- | --- |
| `moon run mobile:build` | Build the local web assets in `apps/mobile/dist` |
| `moon run mobile:android` | Sync plugins, test the watch state and build `Tuki-debug.apk` and `Tuki-Wear-debug.apk` in `apps/mobile/out` with JDK 21 and Android SDK 37 |
| `moon run mobile:ios` | Test the watch state, sync Swift packages and build the embedded watch app, widgets and `apps/mobile/out/Tuki.app` for the simulator on macOS with Xcode 27 or later |
| `moon run mobile:test` | Run [shell tests](tests/mobile.test.ts) and [watch relay tests](watch.test.ts) for storage, link handling, lost connections and platform settings with Node |
| `moon run mobile:integration` | Build the server and check the [watch relay](tests/integration/watch.test.ts) with a paired phone and a scripted agent |
| `moon run mobile:format mobile:lint mobile:typecheck` | Check source formatting, lint and TypeScript |
| `moon run mobile:format-fix` | Apply the formatting checked above |

For Android, set `JAVA_HOME` and `ANDROID_HOME` for the build shell. The Gradle wrapper downloads the pinned distribution. Xcode signs the simulator app locally with an ad hoc identity so it can use Keychain without a developer account. Use Xcode for physical iPhone builds and select a development team locally. The native tasks run locally and never upload a build.

## Check a paired watch

Install both Android APKs from one build on a paired Android phone and Wear OS device (API 30 or later) with Google Play services. The package ID and signing certificate must match. On Apple platforms, use a paired iPhone and Apple Watch running watchOS 10 or later. Install the embedded Tuki watch app. For device signing, give the phone, watch and both widget targets the same App Group (`group.run.tuki.mobile.status`). The phone app supports iOS 16. The widget and Live Activity require iOS 16.2 or later.

You can run most checks below on paired iOS and watchOS 26.5 simulators. Installing `Tuki.app` did not install the watch app there, so also install `Tuki.app/Watch/TukiWatch.app` on the watch simulator. If messages stop after about ten minutes, install the watch app again. Do not use the 27.3 simulators for these checks. The phone app never received the watch's request on them. Android emulators need the Wear OS companion app and Google Play services for the Data Layer. Check automatic installation, dictation, speech and battery saving on physical devices.

1. Pair the phone with a disposable host and turn on **Thread options → Watch and widgets**. Check the [watch guide](../docs/src/content/docs/guides/watch.mdx) for the features and limits. Close Tuki on the phone, lock it and keep it locked for the next two steps.
2. Open a conversation on the watch. Dictate a message, choose **Change**, dictate again and send. Check the exact message on the host. It should show on the watch at once, followed by the progress and the answer. Drafts, attachments and the open conversation in other viewers should be unchanged. Start a conversation with a project and one without. Stop a running turn. Allow one command, deny another and answer a question. Check each choice on the host. Answer a request on desktop while it is on the watch and check that the watch reports it.
3. Leave the watch app for two minutes, return and send. The message must arrive once. Disconnect the host and check that the watch says so, sends nothing and recovers without a tap when the host returns. Cut the connection during a send and check that the watch asks you to look before sending again.
4. Tap **Open on phone**, then unlock Tuki on the phone and check that it opens the conversation. Turn off **Watch and widgets** and check that the watch asks for it. Turn it back on, revoke the phone on the host and check that the watch loses access and tells you to check the pairing.
5. Check the watch, widget and complication with one thread awaiting input, then with two. On a small watch, check that “1 awaiting input” fits and that the screen reader announces the right count. Check the Wear OS tile and iPhone Live Activity separately. After a minute offline, the counts should expire. System scheduling can delay refreshes. These surfaces store counts and timestamps only.

## Dependency review

The [license check](../../.github/quality/licenses.ts) accepts `@capgo/capacitor-native-biometric` 9.0.2 under MPL-2.0 for local builds. It protects the pairing and handles biometric prompts. Review the package license and rerun `moon run root:licenses-js --force` when changing versions.

Before distributing a build, preserve the plugin notices and tell recipients where to obtain the corresponding plugin source under [MPL-2.0, section 3](https://www.mozilla.org/en-US/MPL/2.0/#responsibilities), including any changes made during sync. Review Gradle and Swift package dependencies separately. The JavaScript license check only reads the pnpm report.

## Layout

| Path | Purpose |
| --- | --- |
| `main.ts` | Connect native lifecycle events, scanning, sharing and notifications to the client |
| `watch.ts`, `background.ts` | The [watch relay](#watch-relay). `background.ts` is bundled on its own as `public/watch.js`. Both phones run it without the page. |
| `access.ts` | Give the watch a copy of the pairing while its access is on, and delete the copy when access or the pairing ends |
| `status.ts` | Send activity counts to the widgets while the phone app is open |
| `android/app/…/WatchHost.kt`, `ios/App/App/WatchHost.swift` | Run `watch.js` when the watch asks and pass its answers back |
| `android/app/…/WatchAccess.kt`, `ios/App/App/WatchAccess.swift` | Keep the copy of the pairing that works while the phone is locked |
| `android/companion/`, `android/wear/` | Shared Android messaging and speech, watch screens, tile and complication |
| `ios/App/Shared/`, `ios/App/Watch/`, `ios/App/Widgets/` | Shared Swift models and speech, watch screens, widgets and Live Activity |
| `pairing.ts` | Validate external links and store the pairing in the iOS Keychain or Android Keystore-backed storage |
| `notifications.ts` | Register after permission and stop notifications when the phone disconnects |
| `ios/`, `android/` | Native projects, app permissions, icons and launch screens |
| `native.ts` | Sync the local bundle and build the selected platform |

## Watch relay

The relay connects to the server as one more viewer of the paired phone. It runs the same commands as the other clients, so the server knows nothing about watches. Every request from the watch names the open conversation and gets one answer. A change that nobody asked for goes out as an update without a `reply`.

- Android starts `WatchService` for a request and iOS launches Tuki in the background. The relay hangs up after 45 seconds without a request. iOS allows about 30 seconds of work after each message, so it can hang up sooner.
- Use [patchChat](../../libs/client/src/model/snapshots.ts) for each selected conversation. Merging a replacement chat once left the watch saying **Importing conversation…** during the next turn. In the [relay tests](watch.test.ts), replace chat, outbox and entries separately and check both progress and queued messages.
- The watch asks for the current state every 20 seconds, or every 5 seconds while an agent works. Updates once hid a broken outgoing connection. After five seconds without a round trip, ping before sending. Keep delivering updates while withholding the ping reply and check that only the new connection gets the message.
- A delayed stop after revocation once closed a new pairing. Bind callbacks to the original relay. In the [Swift](ios/Tests/CompanionTests.swift) and [Kotlin](android/companion/src/test/java/run/tuki/companion/LinkTest.kt) tests, replace the relay before running the old callback. Check that only its own callback stops the replacement.
- Only repeat a request for the current state. A message, approval or stop without an answer is uncertain. Ending background work during a ping once let a pending send reconnect. Close the relay with two sends pending and verify that only a fresh watch request opens a socket.
- An empty error once confirmed a failed send. Reject every string error and use the legacy update hint only when the host omits the code. Test a new code with empty text and with the old hint, then reconnect and check that nothing replays.
- Capture the displayed destination when input starts. Reading it after dictation once sent a reply to a replacement agent. Keep the original destination through edits and retries. For questions, also check the request ID and field. Replace the question with an identical one in another viewer and verify that finishing dictation leaves it unanswered.
- A line starting with three backticks once disappeared from both the transcript and speech. In the [host tests](tests/integration/watch.test.ts), check the command in the prompt and the echoed answer. On both watches, choose a season and dictate **Other** for the route. Check that only the choice and the custom route reach the agent. Repeat with **Skip** twice. The agent should receive an empty object. **Decline** sends no answers.
- When access ends, discard private content and reject older updates even after clearing the view. Replay a delayed answer after revocation in both watch state tests. A queued utterance could outlive the answer on Wear OS. Stop playback when the answer changes or disappears. Revoke access while listening and check that speech stops. Leave the app during a send and check that completing it does not restart polling.
- Keep each serialized watch reply and update below 40 KiB in UTF-8. Individual text limits missed the combined cost of long project paths, messages and approvals. Test them together with multibyte text and JSON escapes. Drop whole project rows, then conversations and older messages. Keep identifiers and approvable requests intact.
- The server can append output and file locations after the tool input. A location once made a blank command look complete. Require `hasInput` from the server because output alone can also look like a command. Test an older server that omits the flag, output without input, a blank command with a location and shortened details. None may offer **Allow once** or accept a direct approval. Check that a valid command still shows all its details.
- The copy of the pairing exists only while **Watch and widgets** is on. Delete it when watch access is turned off, the host is forgotten or the phone is revoked. Never log it or send it to the watch.

## Rules and pitfalls

- Use a disposable test host as described in [AGENTS.md](../../AGENTS.md#shared-state). Scan its pairing QR code, check the displayed host and confirm on the phone.
- Check that you can scroll the pairing form above the keyboard. Pair a device and switch the workspace between light and dark themes independently of the system theme. Status and navigation icons must stay visible against both backgrounds. Run `SystemBarsTest` on a disposable Android emulator.
- With strong biometrics available at pairing, unlocking requires the enrolled fingerprint or face after launch and on return from the background. Otherwise the OS protects the stored pairing without a biometric prompt. After enrollment changes, forget and pair again. Forgetting from the lock screen clears local access. Revoke the device on the host too.
- Notifications are off in ordinary builds. To test delivery, set `TUKI_MOBILE_PUSH=1` for both the bundle and native build, configure the [phone push relay](../push-relay/README.md) and supply your own Firebase Android app configuration locally or enable the Push Notifications capability for the signed iOS target. Keep signing and provider files out of Git. Use a device with notification access.
- Validate native links and notification destinations in this shell. Ask for confirmation after unlocking. Pass the thread ID to `openPhoneThread` from `@tuki/client/phone` to select an existing thread. A notification can never submit a prompt or approval.
- Use `@tuki/client/phone-link` to validate the pairing address and `clearSelection` from `@tuki/client/phone` when forgetting a host. The client owns viewer storage and reconnects.
- Keep the WebView on the bundled app origin. The system can deliver `tuki://thread/<id>` and `tuki://pair?url=<encoded-link>` to the app. Prefer the in-app scanner for private pairing links since another app can register a custom scheme.

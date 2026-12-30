# Phone push relay

Run this optional Node.js process on the same private host as the [Tuki server](../server/README.md). It sends a generic alert to one registered device through APNs or FCM. The only app data is `threadId`, which lets the phone open the conversation. Approval decisions still happen in the paired app. Leave `TUKI_PUSH_RELAY_FILE` unset on the server to disable delivery.

## Prepare a private directory

1. Create a directory outside the checkout, Tuki profile, synced folders and agent workspaces. Restrict it to the service account that runs both processes. Use mode `0700` on Unix or a private directory ACL on Windows.
2. Copy [relay.ts](relay.ts), [package.json](package.json) and [package-lock.json](package-lock.json) from the same revision into that directory. Open a separate terminal there. With Node.js 26 and its bundled npm, install the locked production dependencies. This installs both [apns2](https://github.com/AndrewBarba/apns2) and [Firebase Admin](https://firebase.google.com/docs/admin/setup). Only configured senders load.

```sh
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
```

## Configure the relay process

Set `TUKI_PUSH_RELAY_FILE` to the absolute path of a **new** file such as `relay.json` in that directory. In PowerShell use `$env:TUKI_PUSH_RELAY_FILE = Join-Path $PWD 'relay.json'`. In a POSIX shell use `export TUKI_PUSH_RELAY_FILE="$PWD/relay.json"`.

Set the following variables only in the relay terminal. Enable at least one sender. Keep provider keys out of Tuki, the phone app and version control.

| Sender | Settings |
| --- | --- |
| iOS | Enable Push Notifications for the signed app. Create an [APNs signing key](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns) for the app and environment. Set `APNS_KEY_FILE` to the absolute path of its private `.p8` file, `APNS_KEY_ID` to its key ID, `APNS_TEAM_ID` to the Apple developer team ID and `APNS_TOPIC` to the signed app's bundle ID. Set `APNS_ENVIRONMENT` to `sandbox` for the development entitlement or `production` for the production entitlement. |
| Android | Set `FCM_PROJECT_ID` to the Firebase project ID used by the phone build. [Enable the Cloud Messaging HTTP v1 API](https://firebase.google.com/docs/cloud-messaging/send/admin-sdk) and grant the sender permission to send for this project. Configure [Application Default Credentials](https://firebase.google.com/docs/admin/setup) for that identity. If using a credential file, set `GOOGLE_APPLICATION_CREDENTIALS` to its absolute path. |

Run `node relay.ts` and wait for **Phone relay listening on loopback.** The relay binds an available port on `127.0.0.1` and creates the file with the port and a fresh random secret. Never expose this port through a reverse proxy or share the file.

## Connect Tuki

1. Set `TUKI_MOBILE_PUSH=1` in the mobile build environment for the web build, Capacitor sync and native build. Android needs the Firebase client configuration at `apps/mobile/android/app/google-services.json`. Keep the service account file on the relay host. On iOS, sign a device build with the Push Notifications capability in Xcode.
2. In the Tuki server's own launch environment set only `TUKI_PUSH_RELAY_FILE` for push, using the same absolute path. Start or restart the server with phone access enabled. Pair the native app and allow notifications.
3. When a thread needs your input or a turn finishes, Apple or Google receives the device token, generic alert and thread ID. Tap the notification to open the thread. A notification can already be in flight when a phone is revoked. The relay requests a one-minute expiry and keeps no queue.
4. Stop the relay with Ctrl+C. It removes its file on normal shutdown. If the process crashed, stop delivery and verify the relay is gone before removing a stale file. Restart the relay with the same file path. Tuki rereads it for each send.

## Common tasks

Run these commands from the [development workspace](../../DEVELOPMENT.md#set-up). The relay has a separate npm lockfile so workspace installs, server builds and desktop packages omit both SDKs. To update a sender, pin the exact version in the manifest, regenerate the lock with `npm install --package-lock-only --ignore-scripts` in a private copy and review both files. Keep the installed license notices with any copies of the dependencies. Run workspace tools with `pnpm --dir ../..` from this folder. The relay sits outside the pnpm workspace, so `--workspace-root` fails here.

| Command | What it checks |
| --- | --- |
| `moon run push-relay:test` | Loopback requests, fake APNs and FCM senders, private files and failures without provider packages |
| `moon run push-relay:test-deployment` | Installs a clean copy from npm, loads both SDKs and checks startup, unauthorized access and shutdown |
| `moon run push-relay:format push-relay:lint push-relay:typecheck` | Checks the application and tests |
| `moon run server:integration-pairing` | Starts the [test receiver](tests/receiver.ts) as a separate process and checks the real server through registration, restart and revocation |

## Check without sending

The checks above need no accounts or keys. Run the Rust sender tests with `cargo test -p tuki-server --lib runtime::viewers::push::tests`.

If Tuki reports a failed notification, check that both processes use the same private file and that the app's APNs environment or Firebase project matches the sender. Startup verifies local settings only. Neither startup nor the local tests confirm provider acceptance or delivery to a phone.

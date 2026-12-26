# Phone push relay

Run this optional Node.js process on the same private host as the Tuki server. It sends a generic alert to one registered device through APNs or FCM. The only app data is `threadId`, which lets the phone open the conversation. Approval decisions still happen in the paired app. Leave `TUKI_PUSH_RELAY_FILE` unset on the server to disable delivery.

## Prepare a private directory

1. Create a directory outside the checkout, Tuki profile, synced folders and agent workspaces. Restrict it to the service account that runs both processes. Use mode `0700` on Unix or a private directory ACL on Windows.
2. Copy [relay.ts](relay.ts) into that directory and open a separate terminal there. Use Node.js 26. Install [apns2](https://github.com/AndrewBarba/apns2) for iOS and [Firebase Admin](https://firebase.google.com/docs/admin/setup) for Android. Omit the package for a platform you don't use.

```sh
npm install --prefix . --no-save --package-lock=false apns2@14.0.0 firebase-admin@14.7.0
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

## Check without sending

From the repository root run `moon run server:test-relay` or `node --test apps/server/notifications/relay.test.ts`. These tests use a temporary loopback listener and fake senders. They require no provider packages or accounts. The Rust tests run with `cargo test -p tuki-server --lib runtime::viewers::push::tests`.

If Tuki reports a failed notification, check that both processes use the same private file and that the app's APNs environment or Firebase project matches the sender. Startup verifies local settings only. Neither startup nor the local tests confirm provider acceptance or delivery to a phone.

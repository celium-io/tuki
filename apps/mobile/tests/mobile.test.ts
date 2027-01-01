import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { PermissionStatus } from "@capacitor/push-notifications";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  AccessControl,
  AuthenticationStrength,
  BiometryType,
} from "@capgo/capacitor-native-biometric";
import {
  appLock,
  confirmDestination,
  externalLink,
  pairingVault,
  validThreadId,
  type Destination,
} from "../pairing.ts";
import { phoneNotifications, type Push } from "../notifications.ts";

const code = "a".repeat(43);
const origin = "https://workspace.example:4443";
const pair = origin + "/#pair=" + code;
const deepLink = "tuki://pair?url=" + encodeURIComponent(pair);

test("pairing shows only the destination and requires consent for either kind of link", () => {
  for (const link of [pair, deepLink]) {
    const prompts: string[] = [];
    const destination = externalLink(link);
    assert.ok(destination);
    assert.deepEqual(destination, { pair });
    assert.equal(
      confirmDestination(destination, (message) => {
        prompts.push(message);
        return false;
      }),
      false,
    );
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!, /workspace\.example:4443/);
    assert.ok(!prompts[0]!.includes(code));
    assert.ok(confirmDestination(destination, () => true));
  }
});

test("malformed or unrelated URLs never prompt, pair or navigate", () => {
  for (const bad of [
    "",
    "tuki://host/?url=" + encodeURIComponent(pair),
    "tuki://example@pair?url=" + encodeURIComponent(pair),
    "tuki://pair?url=javascript%3Aalert%281%29",
    pair.replace("https:", "http:"),
    pair.replace("workspace", "demo@workspace"),
    pair.replace("/#", "/client#"),
    pair.slice(0, -1),
    pair + "&other=1",
    "tuki://thread/a/b",
    "tuki://thread/a?command=run",
    "tuki://thread/%2f",
  ]) {
    assert.equal(externalLink(bad), undefined);
  }
});

test("notifications may select a thread but cannot inject a link or action", () => {
  const target = externalLink("tuki://thread/sample-thread_1");
  assert.ok(target);
  assert.deepEqual(target, { threadId: "sample-thread_1" });
  assert.equal(
    confirmDestination(target, () => false),
    false,
  );
  assert.ok(confirmDestination(target, () => true));
  for (const bad of [null, {}, "", "a?action", "../", "long".repeat(33), deepLink]) {
    assert.equal(validThreadId(bad), false);
  }
});

test("forgetting a phone cancels a pending permission request and drops late notifications", async () => {
  const events: (string | string[] | Destination)[] = [];
  const listeners = new EventEmitter();
  const requested = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<PermissionStatus>();
  let failOnce = true;
  const plugin: Push = {
    async addListener(event, callback) {
      if (event === "registrationError" && failOnce) {
        failOnce = false;
        throw new Error("Listener unavailable");
      }
      assert.equal(listeners.listenerCount(event), 0, "native listener installed twice");
      listeners.on(event, callback);
      return {
        async remove() {
          listeners.off(event, callback);
        },
      };
    },
    async requestPermissions() {
      requested.resolve();
      return decision.promise;
    },
    async register() {
      events.push("register");
    },
    async unregister() {
      events.push("unregister");
    },
    async removeAllDeliveredNotifications() {
      events.push("clear");
      throw new Error("No permission to remove notifications");
    },
  };
  const push = phoneNotifications(
    "android",
    async () => plugin,
    (link) => events.push(link),
    () => events.push("failed"),
  );
  const prompt = plugin.requestPermissions;
  plugin.requestPermissions = async () => ({ receive: "granted" });
  await push.start(() => events.push("incomplete"));
  listeners.emit("registration", { value: "early" });
  assert.deepEqual(events.splice(0), ["failed"]);
  await push.start(() => events.push("first"));
  assert.deepEqual([...events], ["register"]);
  listeners.emit("registrationError");
  assert.deepEqual(events.splice(0), ["register", "failed"]);
  plugin.requestPermissions = prompt;
  const reconnecting = push.start(() => events.push("reconnecting"));
  await requested.promise;
  await push.clear();
  decision.resolve({ receive: "granted" });
  await reconnecting;
  const tap = (threadId: string) =>
    listeners.emit("pushNotificationActionPerformed", { notification: { data: { threadId } } });
  tap("old-thread");
  listeners.emit("registration", { value: "stale" });
  listeners.emit("registrationError");
  assert.deepEqual([...events], ["unregister", "clear"]);

  plugin.requestPermissions = async () => ({ receive: "denied" });
  await push.start(() => events.push("denied"));
  listeners.emit("registration", { value: "late" });
  assert.deepEqual([...events], ["unregister", "clear"]);

  plugin.requestPermissions = async () => ({ receive: "granted" });
  await push.start((value, platform) => events.push([value, platform]));
  listeners.emit("registration", { value: "new" });
  tap("new-thread");
  tap("new-thread?command=run");
  assert.deepEqual(
    [...events],
    ["unregister", "clear", "register", ["new", "android"], { threadId: "new-thread" }],
  );
});

function biometricDevice(strong: boolean) {
  const entries = new Map<string, { value: string; accessControl?: AccessControl }>();
  const prompts: string[] = [];
  const plugin: Parameters<typeof pairingVault>[0] & { available: boolean; deny: boolean } = {
    available: strong,
    deny: false,
    isAvailable: async () => ({
      isAvailable: plugin.available,
      authenticationStrength: plugin.available
        ? AuthenticationStrength.STRONG
        : AuthenticationStrength.NONE,
      deviceIsSecure: true,
      biometryType: plugin.available ? BiometryType.FINGERPRINT : BiometryType.NONE,
      strongBiometryIsAvailable: plugin.available,
    }),
    isDataSaved: async ({ key }) => ({ isSaved: entries.has(key) }),
    setData: async ({ key, value, accessControl }) => {
      entries.set(key, { value, accessControl });
    },
    getSecureData: async ({ key, title }) => {
      assert.ok(title);
      prompts.push(title);
      const entry = entries.get(key);
      assert.ok(entry);
      assert.equal(entry.accessControl, AccessControl.BIOMETRY_CURRENT_SET);
      if (plugin.deny) throw new Error("Canceled");
      return { value: entry.value };
    },
    getData: async ({ key }) => {
      const entry = entries.get(key);
      assert.ok(entry);
      assert.equal(entry.accessControl, undefined);
      return { value: entry.value };
    },
    deleteData: async ({ key }) => {
      entries.delete(key);
    },
  };
  return { plugin, entries, prompts };
}

test("reopen and foreground require the protected native entry, even when locked out", async () => {
  const { plugin, prompts, entries } = biometricDevice(true);
  const first = pairingVault(plugin);
  assert.equal(await first.load(), null);
  await first.save("paired");
  assert.equal(entries.size, 1);
  const reopened = pairingVault(plugin);
  assert.equal(await reopened.load(), "paired");
  plugin.available = false;
  plugin.deny = true;
  await assert.rejects(reopened.resume(), /Canceled/);
  await assert.rejects(pairingVault(plugin).load(), /Canceled/);
  plugin.deny = false;
  await reopened.resume();
  assert.deepEqual(prompts, Array(4).fill("Unlock Tuki"));
  await reopened.save(null);
  assert.equal(entries.size, 0);
  assert.equal(await pairingVault(plugin).load(), null);
});

test("returning during the first secure write must still authenticate", async () => {
  const { plugin, prompts } = biometricDevice(true);
  const vault = pairingVault(plugin);
  const writing = vault.save("new phone");
  const returning = vault.resume();
  await Promise.all([writing, returning]);
  assert.deepEqual(prompts, ["Unlock Tuki"]);
});

test("a slow revocation cannot erase the next pairing", async () => {
  const { plugin } = biometricDevice(true);
  const vault = pairingVault(plugin);
  await vault.save("first phone");
  const { promise, resolve } = Promise.withResolvers<void>();
  const remove = plugin.deleteData;
  plugin.deleteData = async (entry) => {
    plugin.deleteData = remove;
    await promise;
    return remove(entry);
  };
  const revoke = vault.save(null);
  const next = vault.save("second phone");
  await new Promise<void>((resolve) => setImmediate(resolve));
  resolve();
  await Promise.all([revoke, next]);
  assert.equal(await pairingVault(plugin).load(), "second phone");
});

test("canceling a native biometric prompt leaves the workspace locked without another prompt", async () => {
  const { plugin, prompts } = biometricDevice(true);
  const vault = pairingVault(plugin);
  await vault.save("protected");
  const lock = {
    open: false,
    showModal() {
      this.open = true;
    },
  };
  async function unlock() {
    lifecycle.pause(); // Android starts its biometric activity.
    await vault.resume();
    lock.open = false;
  }
  const lifecycle = appLock(lock, unlock);
  plugin.deny = true;
  lifecycle.pause();
  assert.equal(lock.open, true);
  await assert.rejects(lifecycle.resume()!, /Canceled/);
  await lifecycle.resume(); // Android returns from the biometric activity.
  assert.equal(lock.open, true);
  assert.equal(prompts.length, 1);
  plugin.deny = false;
  await unlock();
  assert.equal(lock.open, false);
  assert.equal(prompts.length, 2);
});

test("phones without strong biometrics use native storage, cleared on upgrade or forget", async () => {
  const { plugin, entries, prompts } = biometricDevice(false);
  const vault = pairingVault(plugin);
  await vault.save("first");
  assert.equal(await pairingVault(plugin).load(), "first");
  await vault.resume();
  assert.deepEqual(prompts, []);
  plugin.available = true;
  await vault.save("second");
  assert.equal(entries.size, 1);
  assert.equal(await pairingVault(plugin).load(), "second");
  assert.deepEqual(prompts, ["Unlock Tuki"]);
  await vault.save(null);
  assert.equal(entries.size, 0);
});

test("the mobile WebView runs bundled assets, accepts no cleartext host and logs no bridge calls", async () => {
  const { default: config } = await import("../capacitor.config.ts");
  assert.equal(config.server, undefined);
  assert.equal(config.loggingBehavior, "none");
  assert.equal(config.webDir, "dist");
  assert.ok(config.plugins);
  assert.equal(config.plugins.SystemBars?.initialViewportFitValueHint, "cover");
  assert.equal(config.plugins.SystemBars?.style, "DARK");
  assert.ok(!config.plugins.Keyboard?.resizeOnFullScreen);
  const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  assert.match(
    read("index.html"),
    /connect-src 'self' https:\/\/models\.dev\/models\.json https:\/\/livebench\.ai\/data\/\d{8}\/table\.csv wss:;/,
  );
  assert.match(read("index.html"), /viewport-fit=cover/);
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
  const plist = read("ios/App/App/Info.plist");
  assert.doesNotMatch(read("native.ts"), /CODE_SIGNING_ALLOWED=NO/);
  assert.match(
    read("ios/App/App/App.swift"),
    /CapacitorView\(\)\s*\.ignoresSafeArea\(\.container\)/,
  );
  assert.match(plist, /NSCameraUsageDescription/);
  assert.match(plist, /NSFaceIDUsageDescription/);
  assert.doesNotMatch(plist, /NSAllowsArbitraryLoads/);
});

test("the Dynamic Island never reads out a raw symbol name", () => {
  const widgets = readFileSync(
    new URL("../ios/App/Widgets/TukiWidgets.swift", import.meta.url),
    "utf8",
  );
  const compact = widgets.slice(widgets.indexOf("} compactLeading: {"));
  assert.equal(compact.match(/Image\(systemName:/g)?.length, 2);
  assert.equal(compact.match(/Image\(systemName: [^\n]*\)\s*\.accessibilityLabel\(/g)?.length, 2);
  assert.match(compact, /monospacedDigit\(\)\s*\.accessibilityLabel\(/);
});

test("Apple Watch toolbar buttons never draw a lime icon on a lime disc", () => {
  const watch = readFileSync(new URL("../ios/App/Watch/TukiWatch.swift", import.meta.url), "utf8");
  const bars = watch.split(".toolbar {").slice(1);
  const controls = bars.flatMap(
    (bar) =>
      bar
        .split(/\n    }\n/)[0]!
        .match(
          /\b(?:[A-Z]\w*(?:Button|Link|Picker)|Button|Toggle|Write|Listen)\b *[({]|toolbarInk/g,
        ) ?? [],
  );
  assert.equal(controls.length, 8);
  controls.forEach((name, index) => assert.equal(name === "toolbarInk", index % 2 === 1, name));
  assert.match(
    watch,
    /#available\(watchOS 26, \*\) \{ foregroundStyle\(\.black\) \} else \{ self \}/,
  );
});

test("watch access works while the phone is locked and ends with the pairing", () => {
  const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  // A watch message starts the app in the background, before a screen or a plugin exists.
  assert.match(
    read("ios/App/App/AppDelegate.swift"),
    /didFinishLaunching[^}]*WatchHost\.shared\.start/s,
  );
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /"\.WatchService"[^>]*>\s*<intent-filter>\s*<action[^>]*REQUEST_RECEIVED/);
  // The copy is readable while locked, stays on this device and is encrypted at rest.
  const access = read("ios/App/App/WatchAccess.swift");
  assert.match(access, /kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly/);
  assert.doesNotMatch(access, /kSecAttrSynchronizable|kSecAttrAccessGroup/);
  const android = "android/app/src/main/java/run/tuki/mobile/";
  assert.match(read(android + "WatchAccess.kt"), /AndroidKeyStore[^]*AES\/GCM\/NoPadding/);
  // A pairing that cannot be read while locked is not a missing one.
  assert.match(
    read("ios/App/App/TukiCompanion.swift"),
    /guard pairing != nil \|\| UIApplication\.shared\.isProtectedDataAvailable else/,
  );
  // A conversation waiting for the phone belongs to the pairing too.
  assert.match(access, /guard let pairing else \{[^}]*removeObject\(forKey: handoff\)/);
  // Android would otherwise end the whole app with the relay's page.
  assert.match(read(android + "WatchHost.kt"), /onRenderProcessGone[^}]*\bstop\(\)\s*return true/);
  // Forgetting the computer goes through the code that deletes the copy.
  assert.match(read("main.ts"), /Promise\.all\(\[access\.save\(null\)/);
  // Both phones forget it when the computer revokes the phone.
  assert.match(read("ios/App/App/WatchHost.swift"), /"revoked" \{\s*_ = WatchAccess\.save\(nil\)/);
  assert.match(read(android + "WatchHost.kt"), /WatchAccess\.clear\(context\)/);
  // The native tests exercise the callback. Both hosts must schedule that guarded stop.
  assert.match(
    read("ios/App/App/WatchHost.swift"),
    /asyncAfter\([^\n]*execute: relay\.callback\(for: context\) \{ self\.stop\(\) \}/,
  );
  assert.match(read(android + "WatchHost.kt"), /postDelayed\(relay\.callback\(owner, ::stop\),/);
  // The host page can reach a computer and nothing else.
  assert.match(
    read(android + "WatchHost.kt"),
    /default-src 'none'; " \+\s*"script-src 'unsafe-inline'; connect-src wss:[\\]">/,
  );
  assert.match(
    read("android/app/proguard-rules.pro"),
    /class run\.tuki\.mobile\.WatchHost\$Bridge/,
  );
});

test("clearing or replacing an answer stops playback on both watches", () => {
  const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  assert.match(
    read("android/wear/src/main/java/run/tuki/wear/WatchActivity.kt"),
    /state = state\.receive\(update\)\s+if \(previous\.detail\?\.answer != state\.detail\?\.answer\) speaker\.interrupt\(\)/,
  );
  assert.match(
    read("ios/App/Watch/WatchLink.swift"),
    /state\.receive\(update\)\s+if state\.detail\?\.answer != previous\.detail\?\.answer \{ reading\.stop\(\) \}/,
  );
});

test("finishing a send on a stopped watch cannot restart polling", () => {
  const source = readFileSync(
    new URL("../android/wear/src/main/java/run/tuki/wear/WatchActivity.kt", import.meta.url),
    "utf8",
  );
  const follow = source
    .split("private fun follow() {")[1]
    ?.split("following = lifecycleScope.launch")[0];
  assert.match(
    follow ?? "",
    /if \(!lifecycle\.currentState\.isAtLeast\(Lifecycle\.State\.STARTED\)\) return/,
  );
});

test("one relay serves both watches and never runs in the phone interface", () => {
  const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  assert.doesNotMatch(read("main.ts"), /from "\.\/(watch|background)"/);
  for (const host of [
    "ios/App/App/WatchHost.swift",
    "android/app/src/main/java/run/tuki/mobile/WatchHost.kt",
  ]) {
    assert.match(read(host), /tukiReceive/);
    // The commands stay in watch.ts. A native copy would drift from it.
    assert.doesNotMatch(read(host), /sendIndependent|selectThread|resumeQueue|newThread/);
  }
});

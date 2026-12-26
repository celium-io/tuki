import { AccessControl, type NativeBiometricPlugin } from "@capgo/capacitor-native-biometric";
import { pairingLink } from "@tuki/client/phone-link";

const protectedKey = "tuki.paired.biometric";
const deviceKey = "tuki.paired.device";

// Android's biometric activity also pauses the WebView. Its return must not restart
// a canceled unlock. Only a transition away from an open workspace triggers a prompt.
export function appLock(
  lock: Pick<HTMLDialogElement, "open" | "showModal">,
  unlock: () => Promise<void>,
) {
  let suspended = false;
  return {
    pause() {
      if (lock.open) return;
      lock.showModal();
      suspended = true;
    },
    resume() {
      if (!suspended) return;
      suspended = false;
      return unlock();
    },
  };
}

// A protected pairing stays protected even when the OS reports a temporary biometric lockout.
export function pairingVault(
  plugin: Pick<
    NativeBiometricPlugin,
    "isAvailable" | "isDataSaved" | "setData" | "getSecureData" | "getData" | "deleteData"
  >,
) {
  let protectedPairing = false;
  let writing = Promise.resolve();
  async function unlock() {
    const { value } = await plugin.getSecureData({
      key: protectedKey,
      reason: "Unlock your Tuki workspace",
      title: "Unlock Tuki",
    });
    if (!value) throw new Error("Pair this phone again.");
    return value;
  }
  async function write(value: string | null) {
    if (value === null) {
      await plugin.deleteData({ key: deviceKey });
      await plugin.deleteData({ key: protectedKey });
      protectedPairing = false;
      return;
    }
    const protect = protectedPairing || (await plugin.isAvailable()).strongBiometryIsAvailable;
    if (protect) {
      await plugin.setData({
        key: protectedKey,
        value,
        accessControl: AccessControl.BIOMETRY_CURRENT_SET,
      });
      protectedPairing = true;
      await plugin.deleteData({ key: deviceKey });
    } else {
      await plugin.setData({ key: deviceKey, value });
    }
  }
  return {
    async load() {
      await writing;
      protectedPairing = (await plugin.isDataSaved({ key: protectedKey })).isSaved;
      if (protectedPairing) return unlock();
      if (!(await plugin.isDataSaved({ key: deviceKey })).isSaved) return null;
      return (await plugin.getData({ key: deviceKey })).value;
    },
    save(value: string | null) {
      // A revoked session can still be clearing both keys when the next pair finishes.
      const saved = writing.then(() => write(value));
      writing = saved.catch(() => {});
      return saved;
    },
    async resume() {
      await writing;
      if (protectedPairing) await unlock();
    },
  };
}

export function validThreadId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

// The same handler receives app links from the OS and QR codes from the camera.
// Never navigate the WebView or display the pairing code in a system prompt.
export type Destination = { threadId: string } | { pair: string };
export function externalLink(raw: string): Destination | undefined {
  if (raw.length > 4096) return;
  let url: URL;
  try {
    url = new URL(raw);
    if (url.username || url.password || (url.port && url.protocol === "tuki:")) return;
    if (url.protocol === "tuki:" && url.host === "thread") {
      const threadId = url.pathname.slice(1);
      if (validThreadId(threadId) && !url.hash && !url.search) return { threadId };
      return;
    }
    if (url.protocol === "tuki:" && url.host === "pair") {
      url = new URL(url.searchParams.get("url") ?? "");
    }
  } catch {
    return;
  }
  if (pairingLink(url.href)) return { pair: url.href };
}

export function confirmDestination(link: Destination, confirm: (message: string) => boolean) {
  return confirm(
    "threadId" in link
      ? "Open this Tuki thread?"
      : "Pair this phone with " +
          new URL(link.pair).host +
          "? Only continue if you trust this computer.",
  );
}

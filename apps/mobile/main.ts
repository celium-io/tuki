import { App } from "@capacitor/app";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { Share } from "@capacitor/share";
import { NativeBiometric } from "@capgo/capacitor-native-biometric";
import {
  backPhone,
  clearSelection,
  forgetSketches,
  isPhoneConnected,
  openPhoneThread,
  openPhoneUrl,
  phoneThreads,
  report,
  resumePhone,
  startPhone,
} from "@tuki/client/phone";
import { phoneNotifications } from "./notifications";
import { watchAccess } from "./access";
import {
  appLock,
  confirmDestination,
  externalLink,
  pairingVault,
  validThreadId,
  type Destination,
} from "./pairing";
import { statusUpdates } from "./status";

interface Companion {
  watch(): Promise<{ enabled: boolean }>;
  setWatch(options: { pairing?: string }): Promise<void>;
  status(options: { counts: string }): Promise<void>;
  speak(options: { text: string }): Promise<void>;
  interrupt(): Promise<void>;
  takeThread(): Promise<{ threadId?: string }>;
  addListener(event: "open", receive: () => void): Promise<unknown>;
}

const lock = document.querySelector<HTMLDialogElement>("#lock")!;
const status = document.querySelector<HTMLElement>("#status")!;
const unlock = document.querySelector<HTMLButtonElement>("#unlock")!;
const forget = document.querySelector<HTMLButtonElement>("#forget")!;
const vault = pairingVault(NativeBiometric);
const platform = Capacitor.getPlatform();
const companion = registerPlugin<Companion>("TukiCompanion");
const interrupt = () => companion.interrupt().catch(() => {});
let foreground = true;
const access = watchAccess(vault, companion, (enabled) =>
  enabled ? counts.update() : counts.stop(),
);
const counts = statusUpdates(
  (value) => companion.status({ counts: value }),
  () =>
    access.enabled() && foreground && !lock.open && isPhoneConnected() ? phoneThreads() : undefined,
);

// The watch can ask for a conversation while the phone is locked in a pocket.
async function continueFromWatch() {
  if (lock.open || !foreground) return;
  const { threadId } = await companion.takeThread();
  if (validThreadId(threadId)) openPhoneThread(threadId);
}

function suspend() {
  counts.stop();
  window.dispatchEvent(new Event("tuki-suspend"));
  void interrupt();
}

const push =
  import.meta.env.PUSH_ENABLED && (platform === "android" || platform === "ios")
    ? phoneNotifications(
        platform,
        async () => (await import("@capacitor/push-notifications")).PushNotifications,
        follow,
        () => report("Notifications are unavailable. Reopen Tuki to try again."),
      )
    : undefined;
let pending: Destination | undefined;
let started = false;

function follow(link?: Destination) {
  if (!link) return;
  if (lock.open) pending = link;
  else if (confirmDestination(link, window.confirm)) {
    if ("threadId" in link) openPhoneThread(link.threadId);
    else openPhoneUrl(link.pair);
  }
}

async function scan() {
  const { CapacitorBarcodeScanner, CapacitorBarcodeScannerTypeHint } =
    await import("@capacitor/barcode-scanner");
  const { ScanResult } = await CapacitorBarcodeScanner.scanBarcode({
    hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
    scanInstructions: "Scan the QR code on your Tuki host",
  });
  const link = externalLink(ScanResult);
  return link && "pair" in link && confirmDestination(link, window.confirm) ? link.pair : "";
}

async function save(value: string | null) {
  if (value !== null) return access.save(value);
  pending = undefined;
  await Promise.all([access.save(null), push?.clear(), interrupt()]);
}

async function enter() {
  if (unlock.disabled || !lock.open) return;
  unlock.disabled = forget.disabled = true;
  status.textContent = "Unlocking…";
  try {
    if (!Capacitor.isNativePlatform()) throw new Error("Open the installed app.");
    if (started) await vault.resume();
    else await access.load();
    lock.close();
    if (started) resumePhone();
    if (pending) {
      follow(pending);
      pending = undefined;
    }
    if (!started) {
      started = true;
      void startPhone({
        load: async () => access.paired(),
        save,
        scan,
        share: async (text) => {
          await Share.share({ text });
        },
        companion: {
          enabled: access.enabled,
          share: access.share,
          speak: (text) => companion.speak({ text }),
          interrupt,
        },
        onConnected: counts.update,
        onDisconnected: suspend,
        onThreadsChanged: counts.update,
        onPaired: push?.start,
      });
    }
    void continueFromWatch().catch(() => {});
  } catch {
    status.textContent = "Could not unlock Tuki. Try again or forget this host and pair again.";
  } finally {
    unlock.disabled = forget.disabled = false;
  }
}

async function launch() {
  lock.showModal();
  lock.oncancel = (event) => event.preventDefault();
  unlock.onclick = enter;
  forget.onclick = async () => {
    if (!window.confirm("Forget this host on your phone? Also revoke the phone on your computer."))
      return;
    unlock.disabled = forget.disabled = true;
    try {
      await save(null);
      clearSelection();
      forgetSketches();
      location.reload();
    } catch {
      status.textContent = "Could not forget this host. Revoke access on your computer.";
      unlock.disabled = forget.disabled = false;
    }
  };
  const lifecycle = appLock(lock, enter);
  await App.addListener("appStateChange", ({ isActive }) => {
    foreground = isActive;
    // A transient iOS interruption can resign active without ever pausing.
    if (!isActive) suspend();
    else {
      counts.update();
      void continueFromWatch().catch(() => {});
    }
  });
  await App.addListener("pause", () => {
    lifecycle.pause();
    suspend();
  });
  await App.addListener("resume", lifecycle.resume);
  await companion.addListener("open", () => void continueFromWatch().catch(() => {}));
  await App.addListener("appUrlOpen", ({ url }) => follow(externalLink(url)));
  if (platform === "android") {
    await App.addListener("backButton", () => {
      if (lock.open || !backPhone()) void App.minimizeApp();
    });
  }
  // The native launch URL survives a WebView reload, including a local disconnect.
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
  if (navigation?.type !== "reload" && !pending) {
    const launch = await App.getLaunchUrl();
    if (launch) pending ??= externalLink(launch.url);
  }
  await enter();
}

void launch();

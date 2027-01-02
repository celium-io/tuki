import { projectActivity } from "../model/activity";
import { promptPrefix } from "../chat/promptLink";
import { protect } from "../host/recovery";
import { codePattern, endpoint, pairingLink, loopback } from "./phoneLink";
import type { PhonePairing } from "@tuki/protocol";
import { PHONE_PROTOCOL_VERSION } from "@tuki/protocol/constants";
import { createElement, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { clearSelection, platform } from "../transport/transport";
import { Phone, PairPhone, type PhoneCompanion } from "./PhoneView";
import { phoneNavigation } from "./navigation";
import { expiryAcknowledgement } from "./Expiry";
import { localHost, pairPhoneHost, report, reportTo } from "../host/host";
import { fileSessions } from "../workspace/fileTabs";
import { forgetSketches } from "../whiteboard/sketches";
import "../style.css";
import "./phone.css";

export { clearSelection, forgetSketches, report };

type Options = (
  | { cookie: true; workspace: ComponentType }
  | {
      cookie?: false;
      load: () => Promise<string | null>;
      save: (value: string | null) => Promise<void>;
    }
) & {
  initialUrl?: string;
  scan?: () => Promise<string>;
  share?: (text: string) => Promise<void>;
  companion?: PhoneCompanion;
  onConnected?: () => void;
  onDisconnected?: () => void;
  onThreadsChanged?: () => void;
  onPaired?: (notify: (token: string, platform: "ios" | "android") => void) => void;
};

const invalid = "Use a fresh pairing link from your Tuki host.";
const unavailable = "Pairing is temporarily unavailable. Try again in a moment.";
const refused = "Could not pair. Check Phone access on your computer.";
const alreadyPaired =
  "This browser is already paired. Reconnect and disconnect it before using a new link.";
const incompatible = "Update Tuki on your phone and computer before connecting.";
const offline = "Cannot reach Tuki. Check your private network and that the host is running.";
const storageFailure =
  "Could not save this pairing securely. Revoke this device on your computer before pairing again.";
async function exchange(origin: string, pair: string, name: string, browser: boolean) {
  const data = JSON.stringify({
    version: PHONE_PROTOCOL_VERSION,
    pair,
    name,
  } satisfies PhonePairing);
  if (browser && !loopback(origin)) {
    const response = await fetch("/pair", {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: data,
      signal: AbortSignal.timeout(15000),
    });
    const { status } = response;
    if (status === 204) return "";
    if (status === 401) throw new Error(invalid);
    if (status === 406) throw new Error(incompatible);
    if (status === 409) throw new Error(alreadyPaired);
    if (status === 408 || status === 429 || status >= 500) throw new Error(unavailable);
    throw new Error(refused);
  }
  return new Promise<string>((resolve, reject) => {
    const ws = new WebSocket(endpoint(origin, browser));
    const timer = setTimeout(() => {
      reject(new Error(offline));
      ws.close();
    }, 15000);
    ws.onopen = () => ws.send(data);
    ws.onmessage = ({ data }) => {
      try {
        const { paired } = JSON.parse(data);
        if (typeof paired !== "string" || !codePattern.test(paired)) throw new Error(invalid);
        resolve(paired);
      } catch {
        reject(new Error(invalid));
      }
      ws.close();
    };
    ws.onclose = ({ code }) => {
      clearTimeout(timer);
      reject(new Error(code === 4406 ? incompatible : code === 4401 ? invalid : offline));
    };
  });
}

let onLink: ((url: string) => void) | undefined;
let pendingLink: string | undefined;
let active = false;
let navigation: ReturnType<typeof phoneNavigation> | undefined;
let pendingThread: string | undefined;
export function phoneThreads() {
  const { threads, projectFolders, projectSnoozes } = localHost.chats.getState();
  return projectActivity(threads, projectFolders, projectSnoozes);
}
export function isPhoneConnected() {
  return active && !localHost.chats.getState().disconnected;
}
export function openPhoneThread(id: string) {
  if (navigation) navigation.follow(id);
  else pendingThread = id;
  // The conversation can already be selected behind the thread list.
  window.dispatchEvent(new Event("tuki-show-chat"));
}
export function openPhoneUrl(url: string) {
  if (onLink) onLink(url);
  else pendingLink = url;
}
export function resumePhone() {
  // Returning from another browser tab must not tear down a workspace terminal.
  if (active && !window.tuki.pairedHost) window.tuki.remote.resume?.();
}
export function backPhone() {
  return !window.dispatchEvent(new Event("tuki-back", { cancelable: true }));
}

export async function startPhone(options: Options) {
  const root = createRoot(document.getElementById("root")!);
  const render = (view: React.ReactElement) => root.render(protect(view));
  const browser = !!options.cookie;
  // Cookies span every port on loopback. Keep this pairing in the browser origin instead.
  const local = browser && loopback(location.origin);
  const localKey = "tuki.localPairing";
  let pairedDevice: string | undefined;
  function followNotification(data: { device?: string; threadId?: string }) {
    if (pairedDevice && data?.device === pairedDevice && typeof data.threadId === "string") {
      openPhoneThread(data.threadId);
    }
  }
  if (browser)
    navigator.serviceWorker?.addEventListener("message", (event) => {
      if (event.origin === location.origin && event.data?.type === "tuki-notification")
        followNotification(event.data);
    });
  const initial = pendingLink ?? options.initialUrl;
  pendingLink = undefined;
  const invitation =
    browser && initial && new URL(initial).hash.startsWith("#pair=") ? initial : "";
  let prompt = browser && initial ? new URL(initial).hash : "";
  let busy = true;
  let generation = 0;
  function showPair(value = "", feedback: { error?: string; notice?: string } = {}) {
    render(
      createElement(PairPhone, {
        key: ++generation,
        value,
        ...feedback,
        browser,
        scan: options.scan,
        connect: pair,
      }),
    );
  }
  onLink = (url) => {
    if (!active && !busy) showPair(url);
  };
  async function pair(value: string, name: string) {
    const link = pairingLink(value, browser);
    if (!link) throw new Error(invalid);
    if (busy || active) return;
    busy = true;
    try {
      if (local && codePattern.test(localStorage.getItem(localKey) ?? ""))
        throw new Error(alreadyPaired);
      const device = await exchange(link.origin, link.pair, name, browser);
      if (local) {
        try {
          localStorage.setItem(localKey, device);
        } catch {
          showPair("", { notice: storageFailure });
          return;
        }
      } else if (!options.cookie) {
        try {
          await options.save(JSON.stringify({ origin: link.origin, device }));
        } catch {
          showPair("", { notice: storageFailure });
          return;
        }
      }
      await connect(link.origin, device, "pair");
    } catch (e) {
      if (
        e instanceof Error &&
        [invalid, incompatible, alreadyPaired, unavailable, refused].includes(e.message)
      )
        throw e;
      throw new Error(offline);
    } finally {
      busy = false;
    }
  }
  async function connect(origin: string, device: string, source: "pair" | "resume") {
    const url = endpoint(origin, browser);
    const attempt = ++generation;
    let workspace = false;
    let deadline: number | undefined;
    const host = pairPhoneHost((owner) =>
      platform(
        async () => ({ url, token: device }),
        undefined,
        {
          cookie: browser,
          connected(fullWorkspace, expires, grantId) {
            workspace = fullWorkspace;
            if (generation !== attempt) return;
            pairedDevice = grantId;
            deadline = expires;
            if (browser && expires) {
              try {
                localStorage.setItem("tuki.browserExpiry", String(expires));
              } catch {
                /* Optional hint after the cookie expires. */
              }
            }
            navigation?.connected();
            options.onConnected?.();
          },
          closed(code, expired) {
            if (generation !== attempt) return;
            pairedDevice = undefined;
            const wasActive = active;
            active = false;
            navigation = undefined;
            pendingThread = undefined;
            clearSelection();
            // Someone may have revoked a lost or borrowed device.
            if (code === 4401) forgetSketches(owner);
            fileSessions(owner).clear();
            if (code === 4401 && !options.cookie) void options.save(null).catch(() => {});
            if (browser && code === 4401) {
              try {
                if (local && localStorage.getItem(localKey) === device)
                  localStorage.removeItem(localKey);
                const saved = Number(localStorage.getItem("tuki.browserExpiry"));
                const until = deadline ?? saved;
                if (until > 0 && until <= Date.now()) expired = true;
                if (saved === deadline || (!deadline && expired)) {
                  localStorage.removeItem("tuki.browserExpiry");
                  localStorage.removeItem(expiryAcknowledgement);
                }
              } catch {
                /* The server still ends the grant. */
              }
            }
            showPair(
              local && !wasActive && source === "resume" ? invitation : "",
              expired
                ? { notice: "Browser access expired. Pair again to continue." }
                : code === 4406
                  ? { error: incompatible }
                  : wasActive
                    ? { notice: "Access was revoked. Pair again to continue." }
                    : { error: browser ? "" : invalid },
            );
          },
        },
        owner,
      ),
    );
    const api = host.platform;
    navigation = phoneNavigation(host, source, pendingThread);
    pendingThread = undefined;
    if (options.onDisconnected || options.onThreadsChanged) {
      host.chats.subscribe((next, previous) => {
        if (generation !== attempt) return;
        if (next.disconnected && !previous.disconnected) options.onDisconnected?.();
        else if (next.threads !== previous.threads) options.onThreadsChanged?.();
      });
    }
    window.tuki = api;
    if (options.share) api.exportThread = options.share;
    root.render(
      createElement("p", { className: "empty-hint", role: "status" }, "Connecting to Tuki…"),
    );
    try {
      await api.remote.start();
    } catch {
      if (attempt === generation) {
        navigation = undefined;
        showPair("", { error: offline });
      }
      return;
    }
    if (attempt !== generation) return;
    active = true;
    async function forget() {
      if (local) {
        await api.remote.request({ type: "phones", action: "forget" });
        if (localStorage.getItem(localKey) === device) localStorage.removeItem(localKey);
      } else if (options.cookie) {
        const response = await fetch("/pair", {
          method: "DELETE",
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        });
        if (response.status !== 204) throw new Error("Disconnect not confirmed.");
        // The socket can end this pairing before the HTTP reply arrives.
        if (generation !== attempt) return;
      } else {
        await api.remote.request({ type: "phones", action: "forget" });
        await options.save(null);
      }
      clearSelection();
      forgetSketches(host);
      location.reload();
    }
    if (options.cookie) api.pairedHost = { origin, forget, expires: deadline };
    if (options.cookie && workspace) {
      if (prompt.startsWith(promptPrefix)) history.replaceState(null, "", "/" + prompt);
      prompt = "";
      if (local && document.documentElement.dataset.temporaryPort === "true")
        reportTo(
          host,
          "Tuki’s usual port is busy. Previous private sketches are unavailable at this temporary address. Restart Tuki when the port is free to reopen them.",
        );
      render(createElement(options.workspace));
      return;
    }
    render(
      createElement(Phone, {
        browser,
        forget,
        origin,
        expires: deadline,
        companion: options.companion,
      }),
    );
    options.onPaired?.((token, platform) => {
      if (!active || generation !== attempt) return;
      void api.remote
        .request({ type: "registerPush", token, platform })
        .catch(() => reportTo(host, "Could not enable notifications. Reopen Tuki to try again."));
    });
  }
  try {
    if (options.cookie) {
      if (!local && invitation) return showPair(invitation);
      const device = local ? localStorage.getItem(localKey) : "";
      if (local && (!device || !codePattern.test(device))) return showPair(invitation);
      await connect(location.origin, device ?? "", "resume");
      if (active && initial) {
        const hash = new URL(initial).hash;
        if (hash.startsWith("#notification=")) {
          const [device, threadId] = hash.slice(14).split("/");
          followNotification({ device, threadId });
        }
      }
      return;
    }
    const saved = await options.load();
    if (!saved) return showPair(initial?.startsWith("https:") ? initial : "");
    const { origin, device } = JSON.parse(saved);
    if (typeof device !== "string" || !codePattern.test(device)) throw new Error(invalid);
    await connect(origin, device, "resume");
  } catch {
    showPair("", { error: "Could not unlock this device. Reopen Tuki or pair again." });
  } finally {
    busy = false;
  }
}

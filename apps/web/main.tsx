import {
  loadEntry,
  PairedWorkspace,
  platform,
  promptPrefix,
  report,
  startWorkspace,
} from "@tuki/client/workspace";

let active = false;
let pending = "";
function onHash() {
  if (!active) openHost();
  else if (location.hash && !location.hash.startsWith(promptPrefix)) location.reload();
}
function openHost() {
  const prompt = location.hash.startsWith(promptPrefix);
  if (prompt) pending = location.hash;
  const token = (!prompt && location.hash.slice(1)) || sessionStorage.getItem("access");
  history.replaceState(null, "", location.pathname);
  if (!token) {
    document.getElementById("root")!.textContent = pending
      ? "Open the private link from your Tuki host in this tab to review the prompt, or paste the prompt link into Tuki."
      : "Open the private link printed by your Tuki host to sign in.";
    return;
  }
  active = true;
  if (pending) history.replaceState(null, "", location.pathname + pending);
  pending = "";
  sessionStorage.setItem("access", token);
  const origin = (location.protocol === "https:" ? "wss://" : "ws://") + location.host;
  window.tuki = platform(async () => ({ url: origin + "/client", token }));
  window.tuki.browser.endpoint = async () => origin + "/browser?token=" + encodeURIComponent(token);
  void startWorkspace(async () => {
    if (document.documentElement.dataset.temporaryPort === "true")
      report(
        "Tuki’s usual port is busy. Previous private sketches are unavailable at this temporary address. Restart Tuki when the port is free to reopen them.",
      );
  });
}
if (document.documentElement.dataset.paired === "true") {
  const initialUrl = location.href;
  history.replaceState(null, "", "/");
  if ("serviceWorker" in navigator)
    void navigator.serviceWorker.register("/sw.js").catch(() => {
      /* Online access still works. */
    });
  void loadEntry(() => import("@tuki/client/phone")).then(
    ({ startPhone, resumePhone, openPhoneUrl }) => {
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) resumePhone();
      });
      window.addEventListener("hashchange", () => {
        const url = location.href;
        history.replaceState(null, "", "/");
        openPhoneUrl(url);
      });
      return startPhone({ cookie: true, initialUrl, workspace: PairedWorkspace });
    },
  );
} else {
  window.addEventListener("hashchange", onHash);
  openHost();
}

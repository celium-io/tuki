import { loadEntry, PairedWorkspace, promptPrefix } from "@tuki/client/workspace";

const initialUrl = location.href;
history.replaceState(null, "", "/");
if (location.protocol === "https:" && "serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js").catch(() => {
    /* Online access still works. */
  });
void loadEntry(() => import("@tuki/client/phone")).then(
  ({ startPhone, resumePhone, openPhoneUrl }) => {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) resumePhone();
    });
    window.addEventListener("hashchange", () => {
      if (location.hash.startsWith(promptPrefix)) return;
      const url = location.href;
      history.replaceState(null, "", "/");
      openPhoneUrl(url);
    });
    return startPhone({ cookie: true, initialUrl, workspace: PairedWorkspace });
  },
);

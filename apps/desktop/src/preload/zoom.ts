import { browserShortcut } from "@tuki/client/shared/browser";
import { webFrame, ipcRenderer } from "electron";
import { stepZoom, zoomSteps, type ZoomAction } from "@tuki/client/shared/zoom";

const storageKey = "tuki.appZoom";
function get() {
  return Math.round(webFrame.getZoomFactor() * 100);
}
function apply(percent: number) {
  if (!zoomSteps.includes(percent)) return;
  webFrame.setZoomFactor(percent / 100);
  // Native caption buttons don't shrink with the renderer.
  document.documentElement.style.setProperty("--app-scale", String(percent / 100));
}

function set(percent: number) {
  if (!zoomSteps.includes(percent)) return;
  apply(percent);
  localStorage.setItem(storageKey, String(percent));
}

window.addEventListener("DOMContentLoaded", () => {
  const saved = Number(localStorage.getItem(storageKey));
  // Previous Mac releases saved Chromium levels between the new percentage steps.
  const current = get();
  apply(
    zoomSteps.includes(saved)
      ? saved
      : zoomSteps.reduce(
          (best, step) => (Math.abs(step - current) < Math.abs(best - current) ? step : best),
          100,
        ),
  );
});

ipcRenderer.on("tuki:zoom", (_event, action: ZoomAction) => set(stepZoom(get(), action)));

// Claim zoom before xterm handles the key. The Browser panel owns page zoom.
window.addEventListener(
  "keydown",
  (event) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      !(event.target instanceof Element) ||
      event.target.closest(
        ".tuki-browser,[data-active=browser] .panel-tab[aria-selected=true],.key-edit",
      )
    )
      return;
    const action = browserShortcut(
      event.code,
      event.ctrlKey || event.metaKey,
      event.altKey,
      event.shiftKey,
    );
    if (action !== "zoomIn" && action !== "zoomOut" && action !== "zoomReset") return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) set(stepZoom(get(), action));
  },
  true,
);

export const zoom = { get, set };

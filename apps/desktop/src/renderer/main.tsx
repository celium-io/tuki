import { hasUnsavedEdits, platform, startWorkspace, type Native } from "@tuki/client/workspace";
import { initializeDesktop } from "./startup";
import "./titlebar.css";
const native = (window as Window & typeof globalThis & { desktop: Native }).desktop;
window.tuki = platform(native.endpoint, native);
window.addEventListener("beforeunload", (event) => {
  if (hasUnsavedEdits() || window.tuki.remote.canReload?.() === false) {
    event.preventDefault();
    event.returnValue = true;
  }
});
void startWorkspace(native.threadWindow ? undefined : initializeDesktop);

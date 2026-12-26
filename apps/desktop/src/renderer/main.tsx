import { platform, startWorkspace, type Native } from "@tuki/client/workspace";
import { initializeDesktop } from "./startup";
import "./titlebar.css";
const native = (window as Window & typeof globalThis & { desktop: Native }).desktop;
window.tuki = platform(native.endpoint, native);
void startWorkspace(initializeDesktop);

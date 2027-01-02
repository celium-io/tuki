// Playwright supplies this document only for tests of two local renderers.
// No production listener serves it or supplies its profile credential.
import { platform, startWorkspace } from "@tuki/client/workspace";
const token = document.querySelector<HTMLMetaElement>('meta[name="test-viewer"]')!.content;
const origin = "ws://" + location.host;
window.tuki = platform(async () => ({ url: origin + "/client", token }));
window.tuki.browser.endpoint = async () => origin + "/browser?token=" + encodeURIComponent(token);
void startWorkspace();

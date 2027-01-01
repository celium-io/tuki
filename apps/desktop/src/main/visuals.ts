import { htmlResponse } from "./browser-host";
import { mainFrameHandler } from "./main-frame";
import { randomUUID } from "node:crypto";
import { protocol, type BrowserWindow } from "electron";
import { z } from "zod";

// Each iframe has a fresh opaque origin and no access to the preload or external resources.
export function installVisuals(win: BrowserWindow) {
  const documents = new Map<string, string>();
  const host = win.webContents;
  host.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  protocol.handle("tuki-visual", (request) => {
    const html = documents.get(request.url);
    if (!html) return new Response(null, { status: 404 });
    return htmlResponse(html, true);
  });
  const handle = mainFrameHandler(host);
  handle("visual:create", (_event, html) => {
    const url = "tuki-visual://" + randomUUID() + "/";
    // A 2 MiB visual plus the client's inline link handler.
    documents.set(
      url,
      z
        .string()
        .max(2_097_152 + 1024)
        .parse(html),
    );
    return url;
  });
  host.ipc.handle("visual:release", (event, url) => {
    if (event.senderFrame === host.mainFrame) documents.delete(url);
  });
  host.on("will-frame-navigate", (event) => {
    if (event.isMainFrame || !documents.has(event.url)) event.preventDefault();
  });
  host.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) documents.clear();
  });
  win.once("closed", () => protocol.unhandle("tuki-visual"));
}

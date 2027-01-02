import { htmlResponse } from "./browser-host";
import { mainFrameHandler } from "./main-frame";
import { randomUUID } from "node:crypto";
import { protocol, type BrowserWindow } from "electron";
import { z } from "zod";

// The default session has one protocol handler. Each window can navigate
// to and release only the opaque URLs it created.
const owners = new Set<Map<string, string>>();
export function installVisuals(win: BrowserWindow) {
  const documents = new Map<string, string>();
  owners.add(documents);
  const host = win.webContents;
  host.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  if (owners.size === 1)
    protocol.handle("tuki-visual", (request) => {
      for (const owner of owners) {
        const html = owner.get(request.url);
        if (html !== undefined) return htmlResponse(html, true);
      }
      return new Response(null, { status: 404 });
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
  win.once("closed", () => {
    owners.delete(documents);
    if (!owners.size) protocol.unhandle("tuki-visual");
  });
}

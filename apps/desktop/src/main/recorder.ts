import { join } from "node:path";
import { session, WebContentsView } from "electron";

export type Recorder = (
  onAudio: (samples: Float32Array) => void,
  onEnd: (failed: boolean) => void,
) => () => void;

// Browsers only offer the microphone to a secure address. This one never leaves the app.
export const recorderScheme = {
  scheme: "tuki-recorder",
  privileges: { standard: true, secure: true },
};
const address = recorderScheme.scheme + "://page/";
const page = `<!doctype html><title>Tuki recorder</title>`;
const headers = {
  "content-type": "text/html",
  "content-security-policy": "default-src 'none'; script-src blob:",
};

// A hidden, sandboxed page with a session of its own holds the microphone. Closing the
// page releases it.
export const openRecorder: Recorder = (onAudio, onEnd) => {
  const partition = session.fromPartition("tuki-recorder");
  const microphone = (permission: string, types?: readonly string[]) =>
    permission === "media" && !!types?.length && types.every((type) => type === "audio");
  partition.setPermissionCheckHandler((_contents, permission, _origin, { mediaType }) =>
    microphone(permission, mediaType && [mediaType]),
  );
  partition.setPermissionRequestHandler((_contents, permission, reply, details) =>
    reply(microphone(permission, "mediaTypes" in details ? details.mediaTypes : undefined)),
  );
  if (!partition.protocol.isProtocolHandled(recorderScheme.scheme))
    partition.protocol.handle(recorderScheme.scheme, () => new Response(page, { headers }));
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, "../preload/recorder.js"),
      session: partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const host = view.webContents;
  let open = true;
  function close() {
    if (!open) return;
    open = false;
    // Naming the view keeps it alive. Electron destroys a page whose view is collected.
    if (!host.isDestroyed()) view.webContents.close();
  }
  function end(failed: boolean) {
    if (!open) return;
    close();
    onEnd(failed);
  }
  host.setWindowOpenHandler(() => ({ action: "deny" }));
  host.on("will-navigate", (event) => event.preventDefault());
  host.once("render-process-gone", () => end(true));
  host.ipc.on("recorder:audio", (_event, samples: unknown) => {
    if (open && samples instanceof Float32Array) onAudio(samples);
  });
  host.ipc.once("recorder:ended", () => end(false));
  host.ipc.once("recorder:failed", () => end(true));
  host.loadURL(address).catch(() => end(true));
  return close;
};

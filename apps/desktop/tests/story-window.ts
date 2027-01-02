const { app, BrowserWindow }: typeof import("electron") = require("electron");
if (process.platform === "darwin") app.setActivationPolicy("accessory");
app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    focusable: false,
    useContentSize: true,
    // Match the smaller Windows runner so local tests also exercise viewport emulation.
    width: 1024,
    height: 720,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
      offscreen: true,
    },
  });
  win.loadURL("about:blank");
});

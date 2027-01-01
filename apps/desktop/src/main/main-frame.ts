export function mainFrameHandler(host: Electron.WebContents): Electron.IpcMain["handle"] {
  return (channel, listener) => {
    host.ipc.handle(channel, (event, ...args) => {
      if (event.senderFrame !== host.mainFrame) throw new Error("Invalid frame");
      return listener(event, ...args);
    });
  };
}

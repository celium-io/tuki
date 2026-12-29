import { protect } from "./host/recovery";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { localHost, report } from "./host/host";
import "./style.css";

export async function mount(onConnected?: (workspace?: string) => Promise<void>) {
  const root = createRoot(document.getElementById("root")!);
  try {
    await localHost.platform.remote.start();
    if (onConnected) {
      const { threads, selected } = localHost.chats.getState();
      await onConnected(threads[selected]?.workspace);
    }
    root.render(<StrictMode>{protect(<App />)}</StrictMode>);
  } catch (error) {
    report(error);
    root.render(<p role="alert">Could not connect to Tuki. {String(error)}</p>);
  }
}

import * as Menu from "@radix-ui/react-dropdown-menu";
import { AppWindow, Check, PanelsTopLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { useHost } from "../host/host";
import type { Thread } from "../chat/history";
import type { Platform } from "../platform/platform";

export function OpenThreadWindow({ thread }: { thread: Thread }) {
  const host = useHost();
  const windows = host.platform.windows;
  if (!windows || thread.transient || thread.archived || thread.sideChat) return null;
  return (
    <Menu.Item onSelect={() => void windows.open(thread.id).catch(host.report)}>
      <AppWindow />
      Open in new window
    </Menu.Item>
  );
}

export function WindowActions({ windows }: { windows: NonNullable<Platform["windows"]> }) {
  const host = useHost();
  const [pinned, setPinned] = useState<boolean>();
  useEffect(() => {
    let active = true;
    void windows.alwaysOnTop().then(
      (value) => {
        if (active) setPinned(value);
      },
      (error) => {
        if (active) host.report(error);
      },
    );
    return () => {
      active = false;
    };
  }, [host, windows]);
  const { showMain } = windows;
  return (
    <>
      {showMain && (
        <Menu.Item onSelect={() => void showMain().catch(host.report)}>
          <PanelsTopLeft />
          Show main window
        </Menu.Item>
      )}
      <Menu.CheckboxItem
        checked={pinned ?? false}
        disabled={pinned === undefined}
        onCheckedChange={(enabled) => void windows.alwaysOnTop(enabled).catch(host.report)}
      >
        Always on top
        <Menu.ItemIndicator>
          <Check />
        </Menu.ItemIndicator>
      </Menu.CheckboxItem>
    </>
  );
}

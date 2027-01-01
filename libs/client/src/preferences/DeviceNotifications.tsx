import * as Dialog from "@radix-ui/react-dialog";
import { Bell, X } from "lucide-react";
import { BrowserAlerts } from "./BrowserAlerts";
import { AnnouncementSettings } from "./AnnouncementSettings";
import "./preferences.css";

export function DeviceNotifications({ text = false }: { text?: boolean }) {
  return (
    <Dialog.Root>
      <Dialog.Trigger
        className={text ? "text-action" : "icon"}
        aria-label="Notifications"
        title="Notifications"
      >
        <Bell aria-hidden />
        {text && "Notifications"}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog phone-alerts"
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <div className="row">
            <Dialog.Title>On this device</Dialog.Title>
            <Dialog.Close className="icon" aria-label="Close">
              <X />
            </Dialog.Close>
          </div>
          <BrowserAlerts />
          <AnnouncementSettings />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

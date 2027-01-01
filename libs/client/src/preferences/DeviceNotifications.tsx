import * as Dialog from "@radix-ui/react-dialog";
import { AudioLines, Bell, X } from "lucide-react";
import { BrowserAlerts } from "./BrowserAlerts";
import { AnnouncementSettings } from "./AnnouncementSettings";
import "./preferences.css";

export function DeviceNotifications({
  text = false,
  screenReaderOnly = false,
}: {
  text?: boolean;
  screenReaderOnly?: boolean;
}) {
  const label = screenReaderOnly ? "Screen reader" : "Notifications";
  const Icon = screenReaderOnly ? AudioLines : Bell;
  return (
    <Dialog.Root>
      <Dialog.Trigger className={text ? undefined : "icon"} aria-label={label} title={label}>
        <Icon aria-hidden />
        {text && label}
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
          {!screenReaderOnly && <BrowserAlerts />}
          <AnnouncementSettings />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

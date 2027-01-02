import * as Dialog from "../Dialog";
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
      <Dialog.Surface
        className="dialog phone-alerts"
        aria-describedby={undefined}
        onKeyDown={Dialog.containKeys}
      >
        <div className="row">
          <Dialog.Title>On this device</Dialog.Title>
          <Dialog.Close className="icon" aria-label="Close">
            <X />
          </Dialog.Close>
        </div>
        {!screenReaderOnly && <BrowserAlerts />}
        <AnnouncementSettings />
      </Dialog.Surface>
    </Dialog.Root>
  );
}

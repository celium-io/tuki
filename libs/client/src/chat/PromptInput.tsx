import type { ComponentPropsWithRef, KeyboardEvent } from "react";
import { ArrowUp, ListPlus, LoaderCircle } from "lucide-react";
import { useViewerPreferences } from "../preferences/store";
import { useHost } from "../host/host";

export function useSendKeys() {
  const { platform } = useHost();
  const phoneInput =
    platform.phone && (!platform.pairedHost || window.matchMedia("(pointer: coarse)").matches);
  const sendKey = useViewerPreferences((s) => s.sendKey);
  return { phoneInput, sendKey };
}

export function PromptInput({
  phoneInput,
  sendKey,
  onSend,
  intercept,
  ...props
}: ComponentPropsWithRef<"textarea"> &
  ReturnType<typeof useSendKeys> & {
    onSend: () => void;
    intercept?: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  }) {
  return (
    <textarea
      dir="auto"
      enterKeyHint={phoneInput ? "enter" : undefined}
      {...props}
      onKeyDown={(event) => {
        if (
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 ||
          intercept?.(event)
        )
          return;
        if (event.key !== "Enter" || event.shiftKey) return;
        if ((phoneInput || sendKey === "mod-enter") && !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        if (!event.repeat) onSend();
      }}
    />
  );
}

export function SendButton({
  sending,
  queueing,
  ...props
}: ComponentPropsWithRef<"button"> & { sending?: boolean; queueing?: boolean }) {
  return (
    <button
      className="send"
      aria-label={queueing ? "Queue message" : "Send message"}
      aria-busy={sending}
      {...props}
    >
      {sending ? <LoaderCircle className="spin" /> : queueing ? <ListPlus /> : <ArrowUp />}
    </button>
  );
}

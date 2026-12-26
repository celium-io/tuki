import type { PushNotificationsPlugin } from "@capacitor/push-notifications";
import { validThreadId } from "./pairing.ts";

export type Push = Pick<
  PushNotificationsPlugin,
  | "addListener"
  | "requestPermissions"
  | "register"
  | "unregister"
  | "removeAllDeliveredNotifications"
>;

type Register = (token: string, platform: "ios" | "android") => void;

export function phoneNotifications(
  platform: "ios" | "android",
  load: () => Promise<Push>,
  open: (link: { threadId: string }) => void,
  failed: () => void,
) {
  let current: Register | undefined;
  let attempt = 0;
  let listening: Promise<void> | undefined;
  let clearing = Promise.resolve();

  async function listen(push: Push) {
    await push.addListener("registration", ({ value }) => current?.(value, platform));
    await push.addListener("registrationError", () => {
      if (current) failed();
    });
    await push.addListener("pushNotificationActionPerformed", ({ notification }) => {
      const threadId: unknown = notification.data?.threadId;
      if (current && validThreadId(threadId)) open({ threadId });
    });
  }

  return {
    async start(register: Register) {
      const session = ++attempt;
      current = undefined;
      try {
        await clearing;
        const push = await load();
        if (session !== attempt) return;
        const permission = await push.requestPermissions();
        if (session !== attempt || permission.receive !== "granted") return;
        current = register;
        await (listening ??= listen(push));
        if (session === attempt) await push.register();
      } catch {
        if (session === attempt) {
          current = undefined;
          failed();
        }
      }
    },
    clear() {
      ++attempt;
      current = undefined;
      // Forgetting the local pairing must still work if the push service is unavailable.
      clearing = clearing
        .then(async () => {
          const push = await load();
          await Promise.allSettled([push.unregister(), push.removeAllDeliveredNotifications()]);
        })
        .catch(() => {});
      return clearing;
    },
  };
}

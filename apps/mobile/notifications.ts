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

  // The native listeners live across pairings. Retry only the unfinished registrations.
  const pending = [
    (push: Push) => push.addListener("registration", ({ value }) => current?.(value, platform)),
    (push: Push) =>
      push.addListener("registrationError", () => {
        if (current) failed();
      }),
    (push: Push) =>
      push.addListener("pushNotificationActionPerformed", ({ notification }) => {
        const threadId: unknown = notification.data?.threadId;
        if (current && validThreadId(threadId)) open({ threadId });
      }),
  ];
  async function listen(push: Push) {
    while (pending[0]) {
      await pending[0](push);
      pending.shift();
    }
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
        await (listening ??= listen(push).catch((error) => {
          listening = undefined;
          throw error;
        }));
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

import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import { z } from "zod";

const request = z.object({
  type: z.enum(["alert", "prompt", "confirm", "beforeunload"]),
  message: z.string().max(4096),
  defaultPrompt: z.string().max(4096),
});
const answer = z.object({
  id: z.uuid(),
  accept: z.boolean(),
  promptText: z.string().max(16384),
});
const cancel = { accept: false, promptText: "" };

export function websiteDialogs(contents: WebContents, notify: (params: object) => void) {
  let pending: { id: string; finish: (reply: typeof cancel) => void } | undefined;
  let allowLeave = false;
  contents.ipc.on("website:dialog", (event, input: unknown) => {
    const result = request.safeParse(input);
    if (!result.success || pending || event.senderFrame !== contents.mainFrame) {
      event.returnValue = cancel;
      return;
    }
    const id = randomUUID();
    const finish = (reply: typeof cancel) => {
      clearTimeout(timeout);
      pending = undefined;
      allowLeave = result.data.type === "beforeunload" && reply.accept;
      event.returnValue = reply;
    };
    // Release the guest even if the relay drops an event or the server stops.
    const timeout = setTimeout(() => finish(cancel), 65_000);
    pending = { id, finish };
    notify({ ...result.data, id, url: contents.mainFrame.url });
  });
  contents.on("will-prevent-unload", (event) => {
    if (allowLeave) event.preventDefault();
    allowLeave = false;
  });
  contents.on("did-navigate", () => {
    allowLeave = false;
  });
  const dismiss = () => pending?.finish(cancel);
  contents.on("render-process-gone", dismiss);
  contents.once("destroyed", dismiss);
  return {
    dismiss,
    answer(input: unknown) {
      const reply = answer.parse(input);
      if (pending?.id !== reply.id) throw Error("This website message is no longer open.");
      pending.finish(reply);
    },
  };
}

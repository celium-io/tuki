import { contextBridge, ipcRenderer } from "electron";

// These APIs have synchronous return values. Only the sandboxed guest waits.
// Neither the application renderer nor Electron's main thread waits for a reply.
function ask(kind: string, message: string, defaultPrompt: string) {
  return ipcRenderer.sendSync("website:dialog", {
    type: kind,
    message: String(message).slice(0, 4096),
    defaultPrompt: String(defaultPrompt).slice(0, 4096),
  }) as { accept: boolean; promptText: string };
}

function checkLeave(event: BeforeUnloadEvent) {
  if (
    event.isTrusted &&
    navigator.userActivation.hasBeenActive &&
    (event.defaultPrevented || event.returnValue)
  )
    ask("beforeunload", "", "");
}

// Electron cancels navigation as soon as will-prevent-unload returns. Ask the
// user at the end of the page's handler list, while the guest is still waiting.
function afterHandlers() {
  window.removeEventListener("beforeunload", checkLeave);
  window.addEventListener("beforeunload", checkLeave);
}

contextBridge.executeInMainWorld({
  func: (request: typeof ask, registered: () => void) => {
    window.alert = (message = "") => {
      request("alert", String(message), "");
    };
    window.confirm = (message = "") => request("confirm", String(message), "").accept;
    window.prompt = (message = "", value = "") => {
      const reply = request("prompt", String(message), String(value));
      return reply.accept ? reply.promptText : null;
    };
    const handler = Object.getOwnPropertyDescriptor(window, "onbeforeunload");
    if (handler?.set) {
      const assign = handler.set;
      Object.defineProperty(window, "onbeforeunload", {
        ...handler,
        set(value) {
          assign.call(this, value);
          if (value) registered();
        },
      });
    }
    const listen = window.addEventListener;
    window.addEventListener = function (this: Window, ...args: Parameters<typeof listen>) {
      listen.apply(this, args);
      if (args[0] === "beforeunload") registered();
    } as typeof listen;
  },
  args: [ask, afterHandlers],
});

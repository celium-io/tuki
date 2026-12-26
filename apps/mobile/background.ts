import { watchRelay } from "./watch";

// Provided by WatchHost on iOS and Android.
declare const tukiHost: {
  publish(json: string): void;
  closed(reason: string): void;
};

let paired = "";
let relay: ReturnType<typeof watchRelay> | undefined;

Object.assign(globalThis, {
  tukiReceive(pairing: string, request: string) {
    if (pairing !== paired) {
      relay?.close();
      paired = pairing;
      relay = watchRelay(
        JSON.parse(pairing),
        (json) => tukiHost.publish(json),
        (reason) => tukiHost.closed(reason),
      );
    }
    void relay!.receive(JSON.parse(request));
  },
  tukiClose() {
    relay?.close();
  },
});

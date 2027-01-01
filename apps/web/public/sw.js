// Never cache conversations, pairing requests, credentials or a stale client bundle.
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(
          '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tuki</title><main><h1>Tuki is offline</h1><p>Check that your computer is awake and both devices are on your private network.</p><a href="/">Try again</a></main>',
          { headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store" } },
        ),
    ),
  );
});

// Only the user's server can encrypt an event for this subscription. Always
// show a visible notification, including when no page is running.
self.addEventListener("push", (event) => {
  const { event: alert, device, context, sound } = event.data.json();
  const body = {
    approval: "Approval needed.",
    question: "A question needs your answer.",
    completed: "A turn finished.",
    failure: "A turn failed.",
  }[alert.kind];
  event.waitUntil(
    self.registration.showNotification(context || "Tuki", {
      body: body || "A thread needs your attention.",
      tag: "tuki-" + alert.id,
      silent: sound === false,
      icon: "/icon-192.png",
      data: { device, threadId: alert.threadId },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { device, threadId } = event.notification.data;
  if (![device, threadId].every((value) => typeof value === "string" && /^[\w-]+$/.test(value)))
    return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const tab = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (tab) {
        await tab.focus();
        tab.postMessage({ type: "tuki-notification", device, threadId });
      } else {
        await self.clients.openWindow("/#notification=" + device + "/" + threadId);
      }
    })(),
  );
});

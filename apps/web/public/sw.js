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

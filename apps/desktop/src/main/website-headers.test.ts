import { test } from "node:test";
import assert from "node:assert/strict";
import { websiteHeaders } from "./website-headers.ts";

test("only a WhatsApp Web navigation omits the app token", () => {
  const url = "https://web.whatsapp.com/";
  const engine = "Chrome/156.0.8078.159 Electron/45.8.3 Safari/537.36";
  const agent = "Mozilla/5.0 Tuki(Beta)/0.1.0-nightly.20270101.1 " + engine;
  const headers = () => ({ "user-agent": agent, Accept: "text/html" });
  assert.deepEqual(websiteHeaders({ url, resourceType: "mainFrame", requestHeaders: headers() }), {
    "user-agent": "Mozilla/5.0 " + engine,
    Accept: "text/html",
  });
  for (const other of [
    "http://web.whatsapp.com/",
    "https://web.whatsapp.com:8443/",
    "https://web.whatsapp.com.example.org/",
    "https://web.whatsapp.com@example.org/",
  ]) {
    assert.deepEqual(
      websiteHeaders({ url: other, resourceType: "mainFrame", requestHeaders: headers() }),
      headers(),
    );
  }
  assert.deepEqual(
    websiteHeaders({ url, resourceType: "subFrame", requestHeaders: headers() }),
    headers(),
  );
  assert.deepEqual(
    websiteHeaders({ url, resourceType: "xhr", requestHeaders: headers() }),
    headers(),
  );
  assert.deepEqual(
    websiteHeaders({ url, resourceType: "mainFrame", requestHeaders: { "User-Agent": engine } }),
    { "User-Agent": engine },
  );
});

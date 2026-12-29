import fc from "fast-check";
import assert from "node:assert/strict";
import { test } from "node:test";
import { addressUrl, browserShortcut, macMenuKey, webUrl } from "./browser.ts";

test("web navigation accepts only explicit HTTP(S) without user credentials", () => {
  assert.equal(
    webUrl("HTTPS://EXAMPLE.ORG:443/path?q=hi there"),
    "https://example.org/path?q=hi%20there",
  );
  assert.equal(webUrl("http://[::1]:8080"), "http://[::1]:8080/");
  for (const value of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,secret",
    "mailto:example@example.org",
    "tuki-preview://test/",
    "chrome://settings",
    "https://user:pass@example.org",
    "https://",
    "ws://localhost:8080",
    "https://localhost:65536",
    "https://example.org/" + "a".repeat(16_384),
  ]) {
    assert.equal(webUrl(value), null, value);
    assert.equal(addressUrl(value), null, value);
  }
});

test("bare ports are local and search text is not an address", () => {
  for (const port of [1, 3000, 4599, 65535])
    assert.equal(addressUrl(String(port)), "http://localhost:" + port + "/");
  for (const value of ["0", "65536", "9999999999", "weather tomorrow", "https://bad host/path"])
    assert.equal(addressUrl(value), null);
  assert.equal(addressUrl("example.org/a b"), "https://example.org/a%20b");
});

test("only user input expands shorthand addresses", () => {
  for (const [input, url] of [
    [" localhost:5173 ", "http://localhost:5173/"],
    ["work.localhost:9000", "http://work.localhost:9000/"],
    ["192.168.0.10:9545", "http://192.168.0.10:9545/"],
    ["10.0.0.1", "http://10.0.0.1/"],
    ["172.31.255.255", "http://172.31.255.255/"],
    ["172.32.0.1", "https://172.32.0.1/"],
    ["10.0.0.1.example.org", "https://10.0.0.1.example.org/"],
    ["localhost/path?a=1", "http://localhost/path?a=1"],
    ["127.0.0.1:8787/api", "http://127.0.0.1:8787/api"],
    ["[::1]:3000", "http://[::1]:3000/"],
    ["example.org:8443", "https://example.org:8443/"],
    ["localhost.example.org", "https://localhost.example.org/"],
    ["example.org", "https://example.org/"],
  ] as const) {
    assert.equal(addressUrl(input), url);
    assert.equal(webUrl(input), null);
  }
  assert.equal(addressUrl("C:\\Users\\example"), null);
  assert.equal(addressUrl("   "), null);
});

test("tab shortcuts use the same key mapping in the native view and UI", () => {
  assert.equal(browserShortcut("Equal", true, false, true), "zoomIn");
  assert.equal(browserShortcut("Minus", true, false, false), "zoomOut");
  assert.equal(browserShortcut("Digit0", true, false, false), "zoomReset");
  assert.equal(browserShortcut("Equal", false, false, true), undefined);
  assert.equal(browserShortcut("KeyW", true, false, false), "close");
  assert.equal(browserShortcut("KeyW", false, false, false), undefined);
  assert.equal(browserShortcut("Tab", true, false, true), "previous");
  assert.equal(browserShortcut("ArrowLeft", false, true, false), "back");
});

test("the Mac menu keeps its own keys and leaves the rest to the page", () => {
  const key = (code: string, ...held: ("metaKey" | "ctrlKey" | "altKey" | "shiftKey")[]) =>
    macMenuKey({
      code,
      metaKey: held.includes("metaKey"),
      ctrlKey: held.includes("ctrlKey"),
      altKey: held.includes("altKey"),
      shiftKey: held.includes("shiftKey"),
    });
  for (const code of ["KeyQ", "KeyH", "KeyM"]) assert.ok(key(code, "metaKey"), code);
  assert.ok(key("KeyW", "metaKey", "shiftKey"));
  assert.ok(key("KeyF", "metaKey", "ctrlKey"));
  assert.ok(key("KeyH", "metaKey", "altKey"));
  for (const code of ["KeyW", "KeyR", "KeyF", "Equal"]) assert.ok(!key(code, "metaKey"), code);
  assert.ok(!key("KeyF", "ctrlKey"));
  assert.ok(!key("KeyW", "ctrlKey", "shiftKey"));
});

test("browser URL fuzzing only accepts canonical HTTP(S) destinations without credentials", () => {
  const chars = fc.string({ unit: "grapheme", maxLength: 80 });
  const url = fc.oneof(
    chars,
    fc
      .tuple(fc.constantFrom("https", "http", "data", "file", "javascript"), chars, chars)
      .map(([scheme, authority, path]) => scheme + "://" + authority + ".example.org/" + path),
    fc.webUrl(),
  );
  fc.assert(
    fc.property(url, (input) => {
      const normalized = webUrl(input);
      if (normalized === null) return;
      const parsed = new URL(normalized);
      assert.ok(["http:", "https:"].includes(parsed.protocol));
      assert.equal(parsed.username + parsed.password, "");
      assert.equal(parsed.href, normalized);
      assert.equal(webUrl(normalized), normalized);
    }),
    { numRuns: 2000 },
  );
  fc.assert(
    fc.property(fc.webUrl(), (input) => {
      assert.equal(webUrl(input), new URL(input).href);
    }),
    { numRuns: 200 },
  );
});

import * as fc from "fast-check";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addressTarget,
  addressUrl,
  projectUrl,
  browserShortcut,
  macMenuKey,
  webUrl,
} from "./browser.ts";

test("only submit deliberate phrases and explicit searches to the search provider", () => {
  assert.equal(addressTarget("rose & fern"), "https://duckduckgo.com/?q=rose+%26+fern");
  assert.equal(addressTarget("?garden"), "https://duckduckgo.com/?q=garden");
  for (const input of ["garden", "localhost:8080", "example.org/a b", "3000"])
    assert.equal(addressTarget(input), addressUrl(input));
  for (const input of [
    "https://bad host",
    "file:///sample file",
    "https://user:demo@example.org",
    "data:text/plain,hello world",
    "localhost:99999",
    "private\nphrase",
    "",
  ])
    assert.equal(addressTarget(input), null);
});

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

test("project previews stay on loopback and require a port", async () => {
  assert.equal(projectUrl("3000"), "http://localhost:3000/");
  assert.equal(projectUrl("127.0.0.1:5173/demo"), "http://127.0.0.1:5173/demo");
  assert.equal(projectUrl("https://[::1]:8443"), "https://[::1]:8443/");
  for (const address of [
    "localhost",
    "localhost:0",
    "0.0.0.0:3000",
    "localhost.example.org:3000",
    "http://user@localhost:3000",
    "localhost:3000/?x",
    "localhost:3000/#x",
    "file:///tmp/site",
  ])
    assert.equal(projectUrl(address), null);
  await fc.assert(
    fc.property(fc.string(), (input) => {
      const address = projectUrl(input);
      if (address)
        assert.match(address, /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):[1-9]\d*\/[^?#]*$/);
    }),
  );
});

test("bare ports are local and search text is not an address", () => {
  for (const port of [1, 3000, 4599, 65535])
    assert.equal(addressUrl(String(port)), "http://localhost:" + port + "/");
  for (const value of ["0", "65536", "9999999999", "weather tomorrow", "https://bad host/path"])
    assert.equal(addressUrl(value), null);
  assert.equal(addressUrl("example.org/a b"), "https://example.org/a%20b");
});

test("Ctrl+Enter completes bare site names without rewriting addresses or ports", async () => {
  assert.equal(addressUrl(" Garden-2 ", "com"), "https://www.garden-2.com/");
  assert.equal(addressUrl("garden"), "https://garden/");
  for (const input of [
    "localhost",
    "LOCALHOST",
    "3000",
    "localhost:3000",
    "127.0.0.1",
    "example.org",
    "https://example.org/path",
    "example/path",
    "weather tomorrow",
    "file:///private",
    "",
  ])
    assert.equal(addressUrl(input, "com"), addressUrl(input), input);
  await fc.assert(
    fc.property(fc.webUrl(), (url) => {
      assert.equal(addressUrl(url, "com"), addressUrl(url));
    }),
  );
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
  assert.equal(browserShortcut("KeyW", true, false, true), "close");
  assert.equal(browserShortcut("KeyW", false, false, false), undefined);
  assert.equal(browserShortcut("KeyF", true, false, false, "find"), "find");
  assert.equal(browserShortcut("KeyF", true, false, false, "files"), undefined);
  assert.equal(browserShortcut("Tab", true, false, true), "previous");
  assert.equal(browserShortcut("ArrowLeft", false, true, false), "back");
});

test("the Mac menu keeps its own keys and leaves the rest to the page", () => {
  const press = (key: string, code: string, held: string) =>
    macMenuKey({
      key,
      code,
      metaKey: held.includes("⌘"),
      ctrlKey: held.includes("⌃"),
      altKey: held.includes("⌥"),
      shiftKey: held.includes("⇧"),
    });
  for (const [key, code, held] of [
    ["q", "KeyQ", "⌘"],
    ["h", "KeyH", "⌘"],
    ["m", "KeyM", "⌘"],
    ["W", "KeyW", "⇧⌘"],
    ["f", "KeyF", "⌃⌘"],
    ["˙", "KeyH", "⌥⌘"],
    // On a French keyboard, Q, W and M sit elsewhere.
    ["q", "KeyA", "⌘"],
    ["W", "KeyZ", "⇧⌘"],
    ["m", "Semicolon", "⌘"],
  ] as const)
    assert.ok(press(key, code, held), held + key);
  for (const [key, code, held] of [
    ["w", "KeyW", "⌘"],
    ["r", "KeyR", "⌘"],
    ["f", "KeyF", "⌘"],
    ["=", "Equal", "⌘"],
    ["a", "KeyQ", "⌘"],
    ["f", "KeyF", "⌃"],
    ["W", "KeyW", "⌃⇧"],
  ] as const)
    assert.ok(!press(key, code, held), held + key);
});

test("a saved address still fits the URL limit after encoding", () => {
  const base = "https://example.org/";
  const exact = base + "a".repeat(16_384 - base.length);
  assert.equal(addressUrl(exact), exact);
  assert.equal(addressUrl(base + "é".repeat(3000)), null);
});

test("browser URL fuzzing only accepts canonical HTTP(S) destinations without credentials", async () => {
  const chars = fc.string({ unit: "grapheme", maxLength: 80 });
  const url = fc.oneof(
    chars,
    fc
      .tuple(fc.constantFrom("https", "http", "data", "file", "javascript"), chars, chars)
      .map(([scheme, authority, path]) => scheme + "://" + authority + ".example.org/" + path),
    // Plain strings almost never form credentials, so generate them directly.
    fc.webUrl({ authoritySettings: { withUserInfo: true } }),
  );
  await fc.assert(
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
  await fc.assert(
    fc.property(fc.webUrl(), (input) => {
      assert.equal(webUrl(input), new URL(input).href);
    }),
    { numRuns: 200 },
  );
});

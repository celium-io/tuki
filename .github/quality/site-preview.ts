import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import type { Browser, Locator } from "@playwright/test";
import { measure } from "./site-performance.ts";

export const beacon = "https://static.cloudflareinsights.com/beacon.min.js";

// Exercise the built page’s script policies without contacting Cloudflare or recording a visit.
async function checkAnalytics(browser: Browser, origin: string) {
  const page = await browser.newPage();
  await page.route("https://static.cloudflareinsights.com/**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "window.beaconLoaded = true",
    }),
  );
  await page.goto(origin);
  for (const [src, expected] of [
    [beacon, true],
    [beacon + "/v123", true],
    [beacon + ".other", false],
  ] as const) {
    const loaded = await page.evaluate(
      (src) =>
        new Promise<boolean>((resolve) => {
          const script = document.createElement("script");
          const target = Object.assign(window, { beaconLoaded: false });
          script.src = src;
          script.onload = script.onerror = () => resolve(target.beaconLoaded);
          document.head.append(script);
        }),
      src,
    );
    assert.equal(loaded, expected, origin + " script policy for " + src);
  }
  await page.close();
}

export async function imageSource(img: HTMLImageElement) {
  await img.decode();
  return img.currentSrc;
}

export async function checkWorkspace(img: Locator, expected: string, built: boolean) {
  const src = await img.evaluate(imageSource);
  const visible = await img.evaluate((el: HTMLImageElement) => {
    const box = el.getBoundingClientRect();
    const expectedHeight = (box.width * el.naturalHeight) / el.naturalWidth;
    return (
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      box.width > 0 &&
      box.height > 0 &&
      Math.abs(box.height - expectedHeight) <= 1
    );
  });
  assert.ok(visible, "The workspace screenshot must be visible at its natural aspect ratio");
  assert.ok(decodeURIComponent(src).includes(expected), src);
  assert.equal(await img.getAttribute("fetchpriority"), "high");
  if (built) assert.ok(src.endsWith(".webp"), src);
  const reserved = await img.evaluate((el: HTMLImageElement) => {
    const sources = el.parentElement?.querySelectorAll("source");
    if (!sources?.length) return false;
    const active = [...sources].find((source) => matchMedia(source.media).matches) ?? el;
    return (
      Number(active.getAttribute("width")) === el.naturalWidth &&
      Number(active.getAttribute("height")) === el.naturalHeight
    );
  });
  assert.ok(reserved, "Reserve the selected workspace screenshot's intrinsic dimensions");
  return src;
}

export async function checkDeviceLinks(home: Locator, prefix = "") {
  const phone = home.locator(`a[href="${prefix}/guides/phone"]`);
  const watch = home.locator(`a[href="${prefix}/guides/watch"]`);
  assert.ok(await phone.isVisible(), "Link to phone pairing from the home page");
  assert.ok(await watch.isVisible(), "Link to the watch preview from the home page");
  assert.match(
    await watch.innerText(),
    /in development/i,
    "Label the watch preview beside its link",
  );
}

// Mirrors Cloudflare's static assets: _headers, _redirects and extensionless pages.
async function serveBuilt(site: "docs" | "website") {
  const dist = resolve("apps", site, "dist");
  assert.ok(existsSync(dist), "Run moon run " + site + ":build first");
  const rules: { pattern: string; headers: Record<string, string> }[] = [];
  for (const line of readFileSync(resolve(dist, "_headers"), "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: {} });
      continue;
    }
    const rule = rules.at(-1);
    const header = line.trim().match(/^([^:]+):\s*(.*)$/);
    assert.ok(rule && header?.[1] && header[2] !== undefined, "Invalid _headers entry");
    rule.headers[header[1].toLowerCase()] = header[2];
  }
  const redirects =
    site === "website"
      ? []
      : readFileSync(resolve(dist, "_redirects"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [from, location, status] = line.split(/\s+/);
            assert.ok(from && location && status, "Invalid _redirects entry");
            return { from, location, status: Number(status) };
          });
  const types: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".gif": "image/gif",
    ".json": "application/json",
    ".wasm": "application/wasm",
    ".xml": "application/xml",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
  };
  const server = createServer((request, response) => {
    if (!request.url) return response.writeHead(400).end();
    const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
    const redirect = redirects.find(({ from }) => from === path);
    if (redirect) return response.writeHead(redirect.status, { location: redirect.location }).end();
    let file = resolve(dist, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(dist + sep)) return response.writeHead(403).end();
    if (!extname(file)) file = site === "website" ? file + ".html" : resolve(file, "index.html");
    const found = existsSync(file) && extname(file);
    const headers: Record<string, string> = {
      "content-type": types[extname(found ? file : ".html")] ?? "text/plain",
    };
    for (const { pattern, headers: list } of rules)
      if (
        pattern === path ||
        pattern === "/*" ||
        (pattern.endsWith("/*") && path.startsWith(pattern.slice(0, -1)))
      )
        Object.assign(headers, list);
    let body = readFileSync(found ? file : resolve(dist, "404.html"));
    if (
      found &&
      request.headers["accept-encoding"]?.includes("gzip") &&
      [".html", ".css", ".js", ".json", ".svg", ".xml", ".wasm"].includes(found)
    ) {
      headers["content-encoding"] = "gzip";
      body = gzipSync(body);
    }
    response.writeHead(found ? 200 : 404, headers);
    response.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

export async function runPreview(
  site: "docs" | "website",
  check: (browser: Browser, origin: string) => Promise<void>,
  port?: number,
) {
  await using server = port === undefined ? await serveBuilt(site) : null;
  let origin: string;
  if (server) {
    const address = server.address();
    assert.ok(address && typeof address !== "string", "Missing preview server port");
    origin = "http://127.0.0.1:" + address.port;
    assert.ok((await fetch(origin + "/")).headers.get("content-security-policy"), "Missing CSP");
  } else {
    assert.ok(
      port && Number.isInteger(port) && port > 0 && port <= 65535,
      "Expected a local port number",
    );
    origin = "http://localhost:" + port;
  }
  const { chromium } = await import("@playwright/test");
  {
    await using browser = await chromium.launch();
    if (server) await checkAnalytics(browser, origin);
    await check(browser, origin);
  }
  if (server && process.argv.includes("--lighthouse")) {
    // Ubuntu runners expose their sandbox-compatible Chrome through CHROME_BIN.
    await measure(site, origin, process.env.CHROME_BIN || chromium.executablePath());
  }
}

export function reportFailure(error: unknown) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

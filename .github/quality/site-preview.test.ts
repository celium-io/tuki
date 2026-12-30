import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

for (const site of ["docs", "website"]) {
  test(site + " rejects an invalid build before launching a browser", () => {
    using repo = mkdtempDisposableSync(join(tmpdir(), "preview-"));
    const dist = join(repo.path, "apps", site, "dist");
    const built = site === "docs" ? ["--built"] : [];
    function rejects(message: string, args = built) {
      const result = spawnSync(
        process.execPath,
        [join(import.meta.dirname, "../../apps", site, "tests", "preview.ts"), ...args],
        { cwd: repo.path, encoding: "utf8", timeout: 10000 },
      );
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stderr.trim(), message);
    }
    if (site === "docs") rejects("Expected a local port number", ["65536"]);
    rejects("Run moon run " + site + ":build first");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "_headers"), "  Orphan: value");
    rejects("Invalid _headers entry");
    writeFileSync(join(dist, "_headers"), "/*\n  X-Content-Type-Options: nosniff");
    if (site === "docs") {
      writeFileSync(join(dist, "_redirects"), "/old /new");
      rejects("Invalid _redirects entry");
      writeFileSync(join(dist, "_redirects"), "/old /new 301");
    }
    writeFileSync(join(dist, "index.html"), "<h1>Example</h1>");
    rejects("Missing CSP");
  });
}

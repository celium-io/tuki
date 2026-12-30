import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const allowed = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "OFL-1.1",
  "Unlicense",
  "Zlib",
]);

// Accept a single identifier or a flat list joined by one operator. More complex
// expressions require review, including mixed operators and license exceptions.
export function permitted(expression: string) {
  const value = expression.trim();
  const body = value.startsWith("(") && value.endsWith(")") ? value.slice(1, -1).trim() : value;
  const operator = body.includes(" AND ") ? " AND " : " OR ";
  const terms = body.split(operator);
  for (const term of terms) {
    const id = term.endsWith("+") ? term.slice(0, -1) : term;
    if (!/^[a-z0-9][a-z0-9.-]*$/i.test(id) || /^(AND|OR|WITH)$/i.test(id)) return false;
  }
  return operator === " AND "
    ? terms.every((id) => allowed.has(id))
    : terms.some((id) => allowed.has(id));
}

type LicenseReport = Record<string, { name: string; versions: string[] }[]>;

export function violations(report: LicenseReport) {
  const found = [];
  let count = 0;
  for (const [license, packages] of Object.entries(report)) {
    count += packages.length;
    const allowedLicense = permitted(license);
    for (const { name, versions } of packages) {
      if (
        /^(?:@agentclientprotocol\/(?:claude-agent-acp|codex-acp)|@anthropic-ai\/(?:claude-agent-sdk|claude-code)|@openai\/codex)(?:$|-)/.test(
          name,
        )
      ) {
        found.push(name + ": agent must be installed separately");
        continue;
      }
      if (allowedLicense) continue;
      // Ship the complete notices for these electron-updater dependencies.
      if (
        versions.length === 1 &&
        ((license === "Python-2.0" && name === "argparse" && versions[0] === "2.0.1") ||
          (license === "BlueOak-1.0.0" &&
            ((name === "graceful-fs" && versions[0] === "4.2.12") ||
              (name === "sax" && versions[0] === "1.8.1"))))
      )
        continue;
      // Local phone builds use this plugin for protected pairing. See apps/mobile/README.md
      // for the MPL source and notice requirements before distributing binaries.
      if (
        license === "MPL-2.0" &&
        name === "@capgo/capacitor-native-biometric" &&
        versions.length === 1 &&
        versions[0] === "9.0.2"
      )
        continue;
      found.push(name + "@" + versions.join(",") + ": " + license);
    }
  }
  if (!count) return ["pnpm reported no production packages"];
  return found.sort();
}

// The relay is installed outside the pnpm workspace. Inspect every locked package,
// including nested and optional packages that may be absent on this runner.
export function relayViolations(
  packages: Record<string, { version: string; license?: string; name?: string }>,
) {
  const report: LicenseReport = Object.create(null);
  for (const [path, pkg] of Object.entries(packages)) {
    if (!path) continue;
    const name = pkg.name ?? path.split("node_modules/").at(-1)!;
    const { version } = pkg;
    // limiter 1.1.5 declares MIT in the legacy licenses array and LICENSE.txt.
    const license = pkg.license ?? (name === "limiter" && version === "1.1.5" ? "MIT" : "Unknown");
    // The private npm install retains the Blue Oak notice in lru-cache.
    if (name === "lru-cache" && version === "11.6.8" && license === "BlueOak-1.0.0") continue;
    (report[license] ??= []).push({ name, versions: [version] });
  }
  return violations(report);
}

if (import.meta.main) {
  const report: LicenseReport = JSON.parse(
    execSync("pnpm licenses list --prod --json --recursive", {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  const relay = JSON.parse(readFileSync("apps/push-relay/package-lock.json", "utf8"));
  const found = [...violations(report), ...relayViolations(relay.packages)];
  for (const line of found) console.error("License not allowed: " + line);
  process.exitCode = found.length ? 1 : 0;
}

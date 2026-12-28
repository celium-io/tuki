import { defineConfig } from "@playwright/test";
import { clearPhoneHostSettings } from "@tuki/testing/server-environment";

// Apply this once for every fixture. Paired tests then supply their own listener.
clearPhoneHostSettings(process.env);
// Let Windows PowerShell build its own module search path when a test opens a shell.
for (const key of Object.keys(process.env))
  if (key.toUpperCase() === "PSMODULEPATH") delete process.env[key];

// Workers inherit this, so every launched app stays off-screen and unfocused.
// Set TUKI_BACKGROUND_WINDOW=0 to watch a run.
process.env.TUKI_BACKGROUND_WINDOW ??= "1";

export default defineConfig({
  projects: [
    { name: "shared", testDir: "." },
    { name: "desktop", testDir: "../apps/desktop/tests" },
  ],
  testMatch: "**/*.spec.ts",
  // Hosted Windows computers can stall for many seconds just after they start.
  timeout: process.env.CI ? 120_000 : 50_000,
  expect: { timeout: process.env.CI ? 30_000 : 10_000 },
  workers: 1,
  reporter: "list",
});

import react from "@vitejs/plugin-react";
import { whiteboardAssets } from "@tuki/client/build";
import { defineConfig } from "electron-vite";
import { resolve } from "node:path";

export default defineConfig({
  main: {
    build: {
      externalizeDeps: { exclude: ["@tuki/client", "electron-updater", "semver"] },
      rollupOptions: {
        input: {
          index: resolve("src/main/index.ts"),
          recognizer: resolve("src/main/recognizer.ts"),
        },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/preload/index.ts"),
          "agent-review": resolve("src/preload/agent-review.ts"),
          "browser-dialogs": resolve("src/preload/browser-dialogs.ts"),
          recorder: resolve("src/preload/recorder.ts"),
        },
      },
    },
  },
  renderer: {
    plugins: [react(), whiteboardAssets()],
    // Preserve font-src 'self' even for the smallest bundled font subsets.
    build: { minify: true, assetsInlineLimit: 0 },
  },
});

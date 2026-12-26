import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { whiteboardAssets } from "@tuki/client/build";

export default defineConfig({
  plugins: [react(), whiteboardAssets()],
  define: { "import.meta.env.PUSH_ENABLED": process.env.TUKI_MOBILE_PUSH === "1" },
  build: { assetsInlineLimit: 0, target: ["safari16", "chrome110"] },
});

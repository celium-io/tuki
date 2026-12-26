import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { whiteboardAssets } from "@tuki/client/build";
export default defineConfig({
  plugins: [react(), whiteboardAssets()],
  build: { assetsInlineLimit: 0 },
});

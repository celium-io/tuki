import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { clientPlugins } from "@tuki/client/build";
export default defineConfig({
  plugins: [react(), ...clientPlugins()],
  build: { assetsInlineLimit: 0 },
});

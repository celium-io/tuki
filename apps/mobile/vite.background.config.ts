import { defineConfig } from "vite";

// The phone runs this file on its own, without a page or a module loader. The app
// build copies it from public/ beside the page.
export default defineConfig({
  publicDir: false,
  build: {
    outDir: "public",
    target: ["safari16", "chrome110"],
    lib: {
      entry: "background.ts",
      formats: ["iife"],
      name: "tukiWatch",
      fileName: () => "watch.js",
    },
  },
});

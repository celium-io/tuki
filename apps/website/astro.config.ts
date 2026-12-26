import { defineConfig, sharpImageService } from "astro/config";

export default defineConfig({
  site: "https://tuki.run",
  image: { service: sharpImageService({ webp: { lossless: true } }) },
  // Cloudflare serves /page and drops a trailing slash, so links and canonicals use that form.
  trailingSlash: "never",
  build: { format: "file", inlineStylesheets: "always" },
  // Keep images in files so the strict Content-Security-Policy never needs data: URLs.
  vite: { build: { assetsInlineLimit: 0 } },
  server: { port: Number(process.env.PORT ?? 4321) },
});

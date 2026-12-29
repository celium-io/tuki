import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { clientPlugins } from "@tuki/client/build";
export default defineConfig({
  plugins: [
    react(),
    ...clientPlugins(),
    {
      name: "compressed-assets",
      apply: "build",
      async writeBundle({ dir }, bundle) {
        if (!dir) return;
        for (const name of Object.keys(bundle)) {
          if (!/^assets\/.*\.(js|css|svg)$/.test(name)) continue;
          const path = join(dir, name);
          const bytes = await readFile(path);
          if (bytes.length < 512) continue;
          const [br, gz] = await Promise.all([
            promisify(brotliCompress)(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }),
            promisify(gzip)(bytes, { level: 9 }),
          ]);
          await Promise.all([writeFile(path + ".br", br), writeFile(path + ".gz", gz)]);
        }
      },
    },
  ],
  build: { assetsInlineLimit: 0 },
});

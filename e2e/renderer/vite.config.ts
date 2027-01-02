import { defineConfig } from "vite";
import { clientPlugins } from "@tuki/client/build";

export default defineConfig({ plugins: clientPlugins(), build: { assetsInlineLimit: 0 } });

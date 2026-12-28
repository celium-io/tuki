import { resolve } from "node:path";
import { defineMain } from "@storybook/react-vite/node";
import { clientPlugins } from "../scripts/build.ts";

export default defineMain({
  async viteFinal(config) {
    config.plugins ??= [];
    config.plugins.push(...clientPlugins());
    if (process.env.TUKI_COVERAGE) {
      const { default: istanbul } = await import("vite-plugin-istanbul");
      config.plugins.push(
        istanbul({
          cwd: resolve("../.."),
          include: ["libs/client/**/*.{ts,tsx}"],
          exclude: ["**/.storybook/**", "**/*.stories.tsx", "**/*.d.ts"],
          forceBuildInstrument: true,
          checkProd: false,
        }),
      );
    }
    return config;
  },
  framework: "@storybook/react-vite",
  stories: ["../src/**/*.stories.tsx"],
  typescript: { docgenSpecifier: "@typescript/typescript6" },
  core: { disableTelemetry: true },
});

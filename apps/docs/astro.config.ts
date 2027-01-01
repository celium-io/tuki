import starlight from "@astrojs/starlight";
import { defineConfig, sharpImageService } from "astro/config";
import starlightLinksValidator from "starlight-links-validator";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import csp from "./csp.ts";
import { sidebar } from "./sidebar.ts";

// Starlight serves the icon directly from public, outside Astro's hashed asset pipeline.
const icon = readFileSync(new URL("./public/images/icon.svg", import.meta.url));

export default defineConfig({
  site: "https://docs.tuki.run",
  image: { service: sharpImageService({ webp: { lossless: true } }) },
  // Cloudflare serves page/index.html at /page and drops a trailing slash, so links use that form.
  trailingSlash: "never",
  // Starlight highlights code with Expressive Code, which keeps its styles in CSS files.
  markdown: { syntaxHighlight: false },
  server: { port: Number(process.env.PORT ?? 4322) },
  integrations: [
    starlight({
      title: "Tuki",
      description: "Open a project, ask a coding agent for help, and review changes in Tuki.",
      logo: {
        light: "./src/assets/tuki-light.svg",
        dark: "./src/assets/tuki-dark.svg",
        alt: "Tuki",
        replacesTitle: true,
      },
      favicon: `/images/icon.svg?v=${hash("sha256", icon).slice(0, 12)}`,
      sidebar,
      // The same look as the earlier Mintlify site: Inter, Tuki's colors and bordered cards.
      customCss: ["@fontsource-variable/inter", "./src/styles/custom.css", "./src/styles/home.css"],
      components: {
        Header: "./src/components/Header.astro",
        PageTitle: "./src/components/PageTitle.astro",
      },
      expressiveCode: {
        themes: ["github-dark", "github-light"],
        defaultProps: { frame: "code" },
        styleOverrides: {
          borderRadius: "16px",
          borderColor: "var(--tuki-card-border)",
          codeBackground: "var(--tuki-code-bg)",
          codeFontFamily: "var(--__sl-font-mono)",
          codeFontSize: "14px",
          codeLineHeight: "24px",
          codePaddingBlock: "14px",
          codePaddingInline: "16px",
          frames: { shadowColor: "transparent", frameBoxShadowCssValue: "none" },
        },
      },
      // The build fails on a broken page link or heading anchor.
      plugins: [starlightLinksValidator({ errorOnLocalLinks: true })],
    }),
    csp(),
  ],
});

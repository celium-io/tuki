# Tuki website

This Astro app builds the public landing page and the 404 page for tuki.run.

## Where it fits

The website owns the images in `src/assets/`. Update those files explicitly when changing the landing page. The docs build and deploy independently. The repository’s verification tasks check and build the site without publishing it.

## Common tasks

Run these from the repository root.

| Command | Result |
| --- | --- |
| `moon run website:dev` | Preview the site on port 4321 or the port set in `PORT`. |
| `moon run website:check` | Check the Astro templates and TypeScript. |
| `moon run website:build` | Generate static files in `apps/website/dist`. |

## Performance checks

The default WebP encoding exceeded the desktop transfer budget. Keep lossless mode in the Astro config and pass the quality setting to both image transforms in `index.astro`. Changing only the service config reused cached images. After a change, check the generated WebP filenames and byte counts in `dist/_astro`, compare decoded pixels with the originals and run the performance check.

Quality runs this check on the PR. To tune a page or reproduce a failure, run `moon run website:performance --force` on an idle machine. It builds the site, checks the Docs link, analytics policy and screenshot on both sides of the mobile breakpoint, then measures the home page with Lighthouse CI. See [browser setup, budgets and reports](../../DEVELOPMENT.md#site-performance).

## Layout

| Path | Purpose |
| --- | --- |
| `src/pages/` | Landing page and custom 404 page |
| `src/layouts/Base.astro` | Shared HTML and metadata |
| `src/assets/` | Original screenshots, logo and icon |
| `public/_headers` | Browser security and caching rules |
| `wrangler.jsonc` | Cloudflare route and static file handling |

Astro inlines the small stylesheets and builds a lossless WebP for each workspace screenshot. Use the [workspace capture procedure](../../.agents/skills/tuki-docs/SKILL.md#show-a-control-when-words-arent-enough) to refresh both images. The README uses the same pair and social previews use the wide PNG. Keep the watch preview labeled and check both sides of the 640 px breakpoint.

## Publishing

Run the [Website workflow](../../.github/workflows/website.yml) manually on
`main` to publish. To also publish pushes that change `apps/website/`, set the
repository variable `WEBSITE_AUTO_DEPLOY` to `true`. Docs-only changes and shared
lockfile updates never trigger a website deployment. Pull requests are only
checked. The workflow serves static files only and needs two repository
secrets: `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` made from
Cloudflare's **Edit Cloudflare Workers** template, limited to that account and
the `tuki.run` zone. The docs use the same secrets. Keep credentials out of the
generated files.

Cloudflare adds the Web Analytics beacon when serving the site. The script policy in `public/_headers` allows the plain and versioned beacon paths. Keep automatic injection enabled in Cloudflare and avoid adding a second snippet to the page.

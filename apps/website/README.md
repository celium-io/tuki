# Tuki website

This Astro app builds the public landing page and the 404 page for tuki.run.

## Where it fits

- **Depends on:** [`libs/client`](../../libs/client/README.md) for the parrot generator only.

The website owns the images in `src/assets/`. Update those files explicitly when changing the landing page. The docs build and deploy independently. The repository’s verification tasks check and build the site without publishing it.

## Common tasks

Run these from the repository root.

| Command | Result |
| --- | --- |
| `moon run website:dev` | Preview the site on port 4321 or the port set in `PORT`. |
| `moon run website:check` | Check the Astro templates and TypeScript. |
| `moon run website:build` | Generate static files in `apps/website/dist`. |
| `moon run website:preview-check` | Build the site and run the [browser checks](tests/preview.ts) without Lighthouse. |
| `moon run root:capture-website` | Build the page and capture its social and README images in a temporary folder. |

Refresh the [panel images](../../.agents/skills/tuki-docs/SKILL.md#refresh-the-website-images) from Storybook before capturing the finished page.

## Performance checks

The default WebP encoding exceeded the desktop transfer budget. Keep lossless mode in the Astro config and pass [the shared quality](src/quality.ts) to every image. Changing only the service config reused cached images. After a change, check the generated WebP filenames and byte counts in `dist/_astro`, compare decoded pixels with the originals and run the performance check.

Browsers fetch lazy images thousands of pixels early. Four screenshots below the first screen once took the phone download from 55 to 126 KiB. Place each one in [`Shot.astro`](src/components/Shot.astro), which holds the download until the reader is close and leaves ordinary lazy loading when scripts are off.

Quality runs this check on the PR. To tune a page or reproduce a failure, run `moon run website:performance --force` on an idle machine. It builds the site, checks the Docs link, analytics policy and screenshot on both sides of the mobile breakpoint, then measures the home page with Lighthouse CI. See [browser setup, budgets and reports](../../DEVELOPMENT.md#site-performance).

## Layout

| Path | Purpose |
| --- | --- |
| `src/pages/` | Landing page and custom 404 page |
| `src/layouts/Base.astro` | Shared HTML, metadata, font and page colors |
| `src/components/` | The changing parrot and the screenshots below the first screen |
| `src/parrot/` | Drawing, swarm animation and timing for the parrot |
| `src/assets/` | Original screenshots, wordmark, icon and font |
| `public/_headers` | Browser security and caching rules |
| `public/fonts/` | The font’s license, published with the site |
| `wrangler.jsonc` | Cloudflare route and static file handling |

Astro inlines the small stylesheets and builds a lossless WebP for each screenshot. The board image changes at 640 px. Check both sides. The README uses `readme.png` and `board-phone.png`, and link previews use `social.png`. All three come from [the website captures](../../.agents/skills/tuki-docs/SKILL.md#refresh-the-website-images).

The birds come from the generator the app uses for new threads, exported as `@tuki/client/parrot`. Import nothing else from the client here. It would add React to the page. Moon lists both generator files as inputs, so a change to them checks this site too. The [boundary test](../../.github/quality/boundaries.test.ts) stops the generator from importing a third file.

## Font

`src/assets/fonts/schibsted-grotesk.woff2` is a subset of [Schibsted Grotesk](https://github.com/schibsted/schibsted-grotesk) under the [Open Font License](public/fonts/schibsted-grotesk-OFL.txt). The font file carries no license text, so the site publishes it at `/fonts/schibsted-grotesk-OFL.txt`. It holds letters, digits and common punctuation at weights 400 to 800. The complete Latin file is 46 KB, most of the phone budget. A missing character falls back to the system font. To add one, download the variable file from [Fontsource](https://fontsource.org/fonts/schibsted-grotesk), extend the list and rebuild it with [fontTools](https://fonttools.readthedocs.io/).

```sh
fonttools varLib.instancer schibsted-grotesk-latin-wght-normal.woff2 wght=400:800 -o site.ttf
pyftsubset site.ttf --layout-features=kern --no-hinting --flavor=woff2 --output-file=schibsted-grotesk.woff2 \
  --unicodes=U+20-22,U+25-29,U+2B-3B,U+3F,U+41-5A,U+61-7A,U+A0,U+B7,U+2019,U+201C,U+201D
```

## Publishing

Run the [Website workflow](../../.github/workflows/website.yml) manually on
`main` to publish. To also publish pushes that change `apps/website/`, set the
repository variable `WEBSITE_AUTO_DEPLOY` to `true`. Changes limited to preview
tests, the docs or the shared lockfile never trigger a website deployment.
Pull requests are only checked. The workflow serves static files only and needs two repository
secrets: `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` made from
Cloudflare's **Edit Cloudflare Workers** template, limited to that account and
the `tuki.run` zone. The docs use the same secrets. Keep credentials out of the
generated files.

Cloudflare adds the Web Analytics beacon when serving the site. The script policy in `public/_headers` allows the plain and versioned beacon paths. Keep automatic injection enabled in Cloudflare and avoid adding a second snippet to the page.

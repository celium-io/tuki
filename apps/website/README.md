# Tuki website

This Astro app builds the public landing page, Download Tuki and the 404 page for tuki.run.

## Where it fits

- **Depends on:** Astro and static assets. The client is used only when refreshing the screenshot.

The website owns the images in `src/assets/`. Update those files explicitly when changing the landing page. The docs build and deploy independently. The repository’s verification tasks check and build the site without publishing it.

## Common tasks

Run these from the repository root.

| Command | Result |
| --- | --- |
| `moon run website:dev` | Preview the site on port 4321 or the port set in `PORT`. |
| `moon run website:check` | Check the Astro templates and TypeScript. |
| `moon run website:build` | Generate static files in `apps/website/dist`. |
| `moon run website:preview-check` | Build the site and run the [browser and isolated installer checks](tests/preview.ts) without Lighthouse. |
| `moon run root:capture-apex` | Render a new workspace PNG for review in the printed temporary directory. |
| `moon run root:capture-website` | Build the website and capture its social card in a temporary directory. |

## Refresh the workspace

1. Install the workspace dependencies and Playwright Chromium as described in [development](../../DEVELOPMENT.md#site-performance). Run `moon run root:capture-apex --force`. The [capture script](../../.agents/skills/tuki-docs/scripts/capture-apex.ts) builds the actual client with a fictional workspace and fixes the clock, locale, viewport and pixel density. Browser requests stay local. Fonts and emoji may vary across operating systems.
2. Edit the [sample projects, threads and conversation](../../libs/client/scripts/apex/main.tsx) and the fictional SVGs beside them. Edit [pinned bookmarks](../../libs/client/scripts/apex/bookmarks.ts) to change the four sample sites and their original icons. The fixture saves local PNGs in the disposable browser profile so the real sidebar can render them without contacting a site. Change the [lap layout](src/lap.html) or [simulated speeds](public/lap.js) once for both the screenshot and the interactive example. Inspect the PNG at full size. Check pinned bookmarks, project icons, nested tasks, agent colors, status counts, model name and the result at Turn 7. The capture waits for the formatted lap result because the raw Markdown can briefly appear while the client starts. If the client moved the chart, use the bounds reported by the capture to update its assertion and the iframe in [home.css](src/home.css). Divide x by 1030 and y by 730 for the percentage offsets.
3. Run `moon run root:capture-apex --force -- --update` to replace [apex.png](src/assets/apex.png) after those checks pass. The homepage and repository README share that file. Check both descriptions against the new image.
4. Run `moon run root:capture-website --force`. Review the resulting `website-social.png` and copy it to `apps/website/src/assets/social.png`. Run `moon run website:preview-check` and try all three corners in the embedded chart. Check the static image on narrow screens.

The capture launches the [client build script](../../libs/client/scripts/apex/build.ts) as a separate Node process. Importing it directly brought Vite and client modules into the root type check without their cache inputs. After changing the build, run `pnpm exec tsc --project tsconfig.tools.json --listFilesOnly` and check that the client sources stay out of that list.

## Download Tuki and performance

[Download Tuki](src/pages/downloads.astro) and the homepage [look up](src/downloads.ts) public nightlies on GitHub only after a click. A stable-only lookup misses those releases. Match the published package name and checksum list on an immutable release. Keep the architecture visible. Browser platform hints cannot reliably distinguish Intel Macs from Apple silicon. Visitors can always open all releases, including when scripts are disabled or the API is unavailable.

The site can deploy before a new nightly. The release note “Desktop includes the Tuki CLI.” identifies bundles. Without it the old Linux app opens the GUI for `--cli`. Keep the release test and installer fixtures aligned so older builds never register a broken command.

Keep the filenames in the [shell](public/install.sh) and [PowerShell](public/install.ps1) installers aligned with the [release job](../../.github/quality/nightly.ts). Both must select an immutable nightly, take the checksum for the exact filename and verify the package before unpacking or launching it. A checksum from the same release catches corruption but cannot establish publisher identity. Test with disposable folders and simulated releases. Real Windows setup tests require an isolated account or VM.

Use the short pipelines only for interactive installs. They execute remote code. An empty response can make a pipeline return success, so download and check the script separately in automation. Keep the shell installer inside one subshell so a truncated script cannot start an installation. Generate the headless endpoints from the same scripts and test the actual copied commands. Reserve new destinations when writing the files, since a second install can finish during the download. The preview check runs the copied commands against fixtures for both failures.

A 1030 px export stretched across the desktop looked blurry beside the live chart. Astro renders four WebP sizes from the same PNG. Keep the full 2060 px source available for high-density desktops. The [preview check](tests/preview.ts) verifies image selection, reserved dimensions and chart alignment. Check both sides of the 640 px breakpoint. Run `moon run website:performance --force` on an idle machine for browser checks and the three-run Lighthouse CI medians. See [setup, budgets and reports](../../DEVELOPMENT.md#site-performance).

## Platform artwork

The Windows and Mac illustrations are original device icons. The [Linux penguin](https://kernel.org/doc/Documentation/images/logo.gif) is Tux by Larry Ewing. Keep the [required credit](https://kernel.org/doc/Documentation/images/COPYING-logo) on the download page.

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

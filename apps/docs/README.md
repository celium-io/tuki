# Tuki docs

The user guides for people using Tuki, built with [Starlight](https://starlight.astro.build) and published to [docs.tuki.run](https://docs.tuki.run). This README is for contributors and isn't published on the site.

## Where it fits

- **Depends on:** nothing at build time. The guides describe labels from [`libs/client`](../../libs/client/README.md) and behavior from [`apps/server`](../server/README.md).
- **Used by:** people using Tuki. The [tools](src/content/docs/agents/tools.mdx) and [workflows](src/content/docs/guides/workflows.mdx) guides also supply examples that the desktop tests assert. The [website](../website/README.md) owns separate copies of the logo, icon and screenshots.

## Common tasks

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `moon run docs:dev` | Previews the site on port 4322 or the port set in `PORT`. |
| `moon run docs:check` | Type-checks the components and configuration. |
| `moon run docs:build` | Writes the site to `apps/docs/dist`. Fails on a broken page link or heading anchor. |
| `moon run docs:validate` | Runs the check and the build. The Quality workflow runs this. |

Full-text search only works in a build. To try a build with the headers Cloudflare sends, run `moon run docs:preview-check`. It builds first and skips Lighthouse. Use the full workspace install for screenshots because the workspace capture reads the docs font. Refresh screenshots with `moon run root:capture-docs -- queue schedule` or `moon run root:capture-workspace`. Review the temporary images before copying them into the guides.

## Performance checks

Quality runs this check on the PR. To tune a page or reproduce a failure, run `moon run docs:performance --force` on an idle machine. It builds and checks the guides, exercises search, scrolling, the image viewer and analytics policy, then measures the home page with Lighthouse CI. See [browser setup, budgets and reports](../../DEVELOPMENT.md#site-performance).

## Layout

| Path | Purpose |
| --- | --- |
| `tests/preview.ts`, `tests/visuals.ts` | Browser journeys and required illustrations for each guide |
| `src/content/docs/` | The guides. Each `.mdx` file's path is its URL. |
| `sidebar.ts` | Navigation. Every guide appears here once. |
| `moved.ts` | Sections that moved to another page or heading. The page title forwards old links. |
| `src/components/` | The workspace preview, guide screenshots and diagrams, feature finder, banner and page title |
| `src/styles/` | Brand colors, the home page and the feature finder |
| `src/assets/` | Logos, which Starlight optimizes |
| `public/images/` | Original screenshots and icon. The home page imports screenshots to also build WebP copies. |
| `public/_headers`, `public/_redirects` | Security headers and redirects for Cloudflare |
| `csp.ts` | Adds each page's script policy after the build |
| `wrangler.jsonc` | Cloudflare route and static file handling |

## Rules and pitfalls

- Register every new page in `sidebar.ts` and link it from `reference/features.mdx`. The repository test fails otherwise.
- Keep each guide under 600 words. The repository test counts what readers see and leaves out code and screenshots. Pages under **Look it up** are exempt.
- When you move or rename a section, add its old ID to `moved.ts`. Use `public/_redirects` when a whole page moves.
- Link pages by absolute path without a file extension, like `/guides/queue#change-waiting-messages`.
- Put uncommon details in a `<details>` block with a `<summary>`, separated from the body by blank lines.
- `public/_headers` allows inline scripts only because `csp.ts` narrows them to each page's own scripts. Keep both in place.
- Both policies allow the plain and versioned Cloudflare Web Analytics beacon. Cloudflare injects the script in production.
- Put a `GuideShot` next to each key UI action. Supply its pixel dimensions, useful alt text and an optional caption. Readers can open the original at full size. Use `GuideFlow` for a sequence that spans screens.
- Run `moon run docs:performance --force` to check visual coverage. New pages require a visible example by default. Register key sections of longer guides in `illustratedSections` in the [preview check](tests/visuals.ts). Keep exceptions limited to text references, troubleshooting and downloads.
- Keep the desktop and paired phone captures at full resolution for the zoom dialog. The watch is a labeled illustration. Astro encodes them as lossless WebP and generates smaller thumbnails for the guide links. Check the dialog in portrait and landscape with reduced motion on and off.
- Use fictional projects and accounts in examples and screenshots. Inspect each image before committing it.
- Follow the [Tuki docs skill](../../.agents/skills/tuki-docs/SKILL.md) for tone, screenshots and preview checks.

## Publishing

Run the [Docs workflow](../../.github/workflows/docs.yml) manually on `main` to publish to docs.tuki.run. To also publish pushes that change `apps/docs/`, set the repository variable `DOCS_AUTO_DEPLOY` to `true`. Changes limited to preview tests, the website or the shared lockfile never trigger a docs deployment. It uses the same Cloudflare secrets as the website. Pull requests are only checked. See the [website publishing setup](../website/README.md#publishing) for the token's scope.

## Related docs

- [Documentation and website](../../DEVELOPMENT.md#documentation-and-website)
- [Documentation review](../../AGENTS.md#documentation-review)

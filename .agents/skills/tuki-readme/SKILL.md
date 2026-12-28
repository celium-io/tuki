---
name: tuki-readme
description: Write, update and review the README of a Tuki app or library (apps/* and libs/*), the repository README and DEVELOPMENT.md. Use when adding a package, changing a package's commands, layout, environment or responsibilities, changing setup or checks, or reviewing a PR that does.
---

# Tuki READMEs

A package README answers the first questions of a contributor who opens that folder: what this is, how it fits with the rest, how to run and check it, where things live and what to watch out for. People using Tuki read the guides in `apps/docs` instead. Write for that contributor and nobody else.

Every package under `apps/` and `libs/` and the [shared test workspace](../../../e2e/README.md) needs a `README.md`. `.github/quality/repository/documentation.test.ts` checks that each one exists, starts with a heading, names only real `moon run` tasks and links only to files and Markdown headings that exist.

## Before writing

1. Read the package's `moon.yml`, its manifest (`package.json` or `Cargo.toml`) and the top-level comments of its entry files. List the tasks, dependencies and environment variables from the code, not from memory.
2. Find who depends on the package with `dependsOn` in the other `moon.yml` files.
3. Read the [development guide](../../../DEVELOPMENT.md) and [AGENTS.md](../../../AGENTS.md). Link to them for setup, privacy, verification and shared-state rules. Copy nothing that already has a home there.

## Shape

Use this order. Drop a section that would be empty. Aim for 30 to 80 lines.

```markdown
# <Package name>

<One sentence: what it is and what it does for Tuki.>

<Optional: two or three sentences on what it owns and what it leaves to others.>

## Where it fits

- **Depends on:** <packages, with links to their READMEs>
- **Used by:** <packages>

## Common tasks

| Command | What it does |
| --- | --- |
| `moon run <project>:<task>` | <result> |

## Layout

| Path | Purpose |
| --- | --- |
| `src/…` | <what lives there> |

## Rules and pitfalls

- <Package-specific rules a newcomer would break. Link to the AGENTS.md section for shared ones.>

## Related docs

- <Links to the DEVELOPMENT.md sections, AGENTS.md sections and user guides that matter here.>
```

## Style

- Open with the plain sentence. Skip badges, licence, install steps and marketing. Setup lives in `DEVELOPMENT.md`.
- Show real commands from `moon.yml`, run from the repository root. Prefer `moon run` over raw `cargo` or `pnpm`.
- Use tables for commands and paths, short bullets for rules. No walls of text.
- Name the state owner when it matters, for example "Rust owns durable conversations".
- Describe a folder's purpose, not every file. List a single file only when a contributor must find or avoid it, such as generated bindings.
- Use relative links that work on GitHub. Link to sibling READMEs instead of describing other packages.
- Keep personal paths, accounts and private context out. Use fictional examples, as in the [privacy review](../../../AGENTS.md#privacy-review).

## The repository README and DEVELOPMENT.md

The root `README.md` is the project's front page for people deciding whether to try Tuki. Keep it under 120 lines in this order: a one-line pitch, links, the screenshot, a status note, **Why Tuki**, **Install**, **Build from source**, **Documentation**, the package table, **Contributing**, **Security** and **License**.

- Open with the landing page’s headline and subtitle. Change both files together.
- In **Why Tuki**, name what the reader can do in a plain sentence and link the feature. Lead with what other agent apps rarely have, such as the activity board and the build queue. Never invent numbers or comparisons, and label anything still in development.
- Cut lines that could describe any product. Avoid slogans as headings, “not this, but that” contrasts, lists of three added for rhythm and a clever last sentence.
- Link features to the published guides on `docs.tuki.run` instead of describing them. If a guide lacks the detail, add it there.
- Name agents in plain text and keep the line that Tuki isn't affiliated with their makers.
- Put contributor material in `DEVELOPMENT.md`: development setup, architecture and storage, Storybook, site performance, verification, privacy review, checks and coverage. Package-specific operations, such as installers or deployment, belong in that package's README.

`repository/documentation.test.ts` checks the README's length, section order and that every `docs.tuki.run` link matches a guide and heading.

## Keep it current

Update the README in the same PR when a package's tasks, layout, environment variables, dependencies or responsibilities change. During the documentation review, compare each touched package's README with its `moon.yml` and entry points. Then run

```sh
moon run root:test-repository
```

Complete the [project context review](../../../AGENTS.md#project-context-review). When a setup or verification step fails for a repeatable reason, record the prerequisite and the check in the owning package README. Link to shared guidance for rules that span packages.

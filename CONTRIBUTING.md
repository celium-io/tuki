# Contributing to Tuki

Start with a bug report or feature request. For security issues, follow the [private reporting instructions](SECURITY.md). The [Code of Conduct](CODE_OF_CONDUCT.md) applies to all project spaces.

## Before writing code

Wait for the maintainer to label the issue `accepted` and agree on the approach. Link that issue in your pull request. Outside contributors may have one open pull request at a time. The maintainer may close unsolicited changes or additional pull requests without review. Expect weekly triage when the maintainer is available.

## Make a change

1. Fork the repository and create a branch from `main`. Use the [development setup](DEVELOPMENT.md#set-up) and read [the project rules](AGENTS.md).
2. Add a test that fails for the reported reason. Make the change and run the relevant [checks](DEVELOPMENT.md#verification). Describe the result and anything you could not run.
3. Update the user guide for visible changes and the package README for development changes. Use fictional examples and inspect images and metadata before committing.
4. Sign off each commit. Open a pull request with a [typed title](#pull-request-title), the issue link, expected behavior and evidence. Maintainers complete the review sections of the template.

## Pull request title

Write the title as a [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/). Add a scope in parentheses if it helps, for example `feat(whiteboard): keep diagrams connected`. The title becomes the commit subject on `main` and a line in the nightly release notes, so describe the result for people using Tuki. The `title` check runs again when you edit it. Re-running an old check reads the old title.

| Type | Use it for | Release notes |
| --- | --- | --- |
| `feat` | New or changed behavior | New |
| `fix` | A bug fix | Fixed |
| `perf` | Faster or lighter behavior | Improved |
| `revert` | Undoing an earlier change | Other changes |
| `docs` | Guides, READMEs and the website | Left out |
| `refactor` | Code changes with the same behavior | Left out |
| `test` | Tests only | Left out |
| `build` | Packaging and build configuration | Left out |
| `ci` | GitHub Actions and the checks they run | Left out |
| `chore` | Dependencies and other maintenance | Left out |
| `style` | Formatting only | Left out |

Add `!` before the colon if people must do something after updating, for example `feat(cli)!: rename the profile option`. Breaking changes of any type go first in the notes. Commits on your branch can use any subject.

## Sign-off

Contributions are licensed under [Apache-2.0](LICENSE). By signing off you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/). Read it first. Your name and email become public. You can configure a GitHub noreply address before committing.

Use `git commit -s` to add the `Signed-off-by` trailer. The name and email must match the commit author. To sign off your own most recent commit after checking its contents and author, use `git commit --amend --no-edit -s`. Never sign on behalf of someone else. Only Dependabot's own commits in its own pull requests are exempt. Sign off any commit you add to one.

## AI assistance

Outside contributors may use AI tools. Write the issue and pull request description yourself, describe how you used the tool and add an `Assisted-by: Tool name` trailer to each assisted commit. Review every line, check the right to contribute it and be ready to explain and maintain it. The maintainer may close undisclosed or unreviewed submissions.

See [Governance](GOVERNANCE.md) for how decisions are made.

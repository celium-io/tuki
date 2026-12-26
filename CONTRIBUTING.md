# Contributing to Tuki

Start with a bug report or feature request. For security issues, follow the [private reporting instructions](SECURITY.md). The [Code of Conduct](CODE_OF_CONDUCT.md) applies to all project spaces.

## Before writing code

Wait for the maintainer to label the issue `accepted` and agree on the approach. Link that issue in your pull request. Outside contributors may have one open pull request at a time. The maintainer may close unsolicited changes or additional pull requests without review. Expect weekly triage when the maintainer is available.

## Make a change

1. Fork the repository and create a branch from `main`. Use the [development setup](DEVELOPMENT.md#set-up) and read [the project rules](AGENTS.md).
2. Add a test that fails for the reported reason. Make the change and run the relevant [checks](DEVELOPMENT.md#verification). Describe the result and anything you could not run.
3. Update the user guide for visible changes and the package README for development changes. Use fictional examples and inspect images and metadata before committing.
4. Sign off each commit. Open a pull request with the issue link, expected behavior and evidence. Maintainers complete the review sections of the template.

## Sign-off

Contributions are licensed under [Apache-2.0](LICENSE). By signing off you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/). Read it first. Your name and email become public. You can configure a GitHub noreply address before committing.

Use `git commit -s` to add the `Signed-off-by` trailer. The name and email must match the commit author. To sign off your own most recent commit after checking its contents and author, use `git commit --amend --no-edit -s`. Never sign on behalf of someone else. Only Dependabot's own commits in its own pull requests are exempt. Sign off any commit you add to one.

## AI assistance

Outside contributors may use AI tools. Write the issue and pull request description yourself, describe how you used the tool and add an `Assisted-by: Tool name` trailer to each assisted commit. Review every line, check the right to contribute it and be ready to explain and maintain it. The maintainer may close undisclosed or unreviewed submissions.

See [Governance](GOVERNANCE.md) for how decisions are made.

## Contributor checklist

- [ ] Link the accepted issue and describe what changed in your own words.
- [ ] Start the title with a type such as `feat:` or `fix:`. See `CONTRIBUTING.md#pull-request-title`.
- [ ] Sign off each commit with `git commit -s`. Disclose any AI assistance as described in `CONTRIBUTING.md`.
- [ ] List the tests you ran and any documentation changes. Remove personal data from examples and images.

## Change

<!-- What can the user observe? Which code owns the decision? What duplicate or obsolete path was removed?
For each new read, which fields are missing from the live view and patches?
For each new command, explain which effect or permission the existing commands cannot express. -->

## Regression evidence

<!-- Name the failing case and the assertion that now catches it. Include stale or unauthorized callers and reopened state where relevant. -->

<details>
<summary>Maintainer review before merging</summary>

## Coverage and failure cases

- [ ] State the effect observed through the real client and adapter, the negotiated versions, and the assertion that fails when the operation is removed.
- [ ] Check rejection, stale and unauthorized actions, restart and ordering where applicable. Explain any inapplicable checks.
- [ ] Follow the Storybook procedure in `DEVELOPMENT.md#storybook`. Map affected states and private controls to built stories, play assertions, phone layouts and reviewed visual diffs. Report `moon run desktop:test-storybook`, accessibility results and how the check catches a missing outcome. Explain any inapplicable states.
- [ ] Report the Rust, Node and Storybook measurements and mutation results. Explain any changed scope or baseline.

## Completion review

- [ ] Recheck behavior, tests, documentation and verification after each fix and integration. Record what failed through the real caller and how the regression now detects it.
- [ ] Repeat the review on the resulting revision. Keep the task active while gaps, missing tests, reviews or required checks remain. Do not automatically settle the thread. For any blocker, give the remaining risk and the exact decision or access needed.

## Client performance

- [ ] For shared UI, transport, server views or phone lifecycle, follow `.agents/skills/tuki-client/SKILL.md`. Compare 10,000 messages before and after. Report the slowest input during streaming (100 ms target), median and slow scroll frames (60 Hz target), peak rows and initial phone payload. Distinguish emulation from physical devices and disclose gaps. For unrelated work, explain why performance is unaffected.

## Project context review

- [ ] Identify each reusable lesson from implementation, fixes and review. Link the rule, skill or package guidance updated in this same PR and its regression test or manual check. If nothing changed, explain why the current guidance suffices.
- [ ] For each fixed anti-pattern, weak test or class of bug, link the guard that now fails if it returns and the other instances you fixed or listed.
- [ ] A reviewer checked the resulting guidance for accuracy, duplication and private details.

## Privacy review

<!-- Describe what you checked without quoting sensitive values. Recheck the combined diff after integration. -->

- [ ] I checked the full diff, commit metadata and PR text for private context, local artifacts, credentials and personal identifiers.
- [ ] I verified examples use fictional data and inspected changed screenshots, generated assets and their metadata.
- [ ] An independent reviewer repeated the privacy review. Record the result before merging.

## Documentation review

<!-- Required for every PR. Compare the full diff with apps/docs, README.md, DEVELOPMENT.md and the README of each touched app or library. Use .agents/skills/tuki-docs/SKILL.md and .agents/skills/tuki-readme/SKILL.md. Choose one and give the evidence below. -->

New features and changes to user-visible behavior require updated guides in apps/docs in the same PR. Reviewers must block the merge if the steps, examples, screenshots or diagrams no longer match the feature.

- [ ] I updated the affected docs in the same PR. Name the guides and the steps, screenshots or diagrams you checked on desktop and phone. Identify each new UI task and the visual that shows its control or result.
- [ ] This PR has no effect on users. Explain why the existing guides still apply.

## Site performance

- [ ] For each affected site, record the browser result and three-run Lighthouse CI medians for mobile and desktop (score, largest contentful paint, layout shift, blocking time and transfer size). Check the budgets in DEVELOPMENT.md and link the Quality run. Mark this section inapplicable if neither site is affected.

## Verification

<!-- Link the Quality run on the exact PR head. Give the results of `title`, `plan`, `verify`, `coverage`, `mutations` and `merge-ready`, with the selected mutation suites or the reason for a skip. List the focused tests you ran locally. If main moved, name the commit you compared with and the combined tree you reviewed. Integrate and wait for new checks only when AGENTS.md#before-merging calls for it. -->
<!-- Separate scripted evidence from real-provider checks. State skipped checks, remaining risks and any required client, host or profile updates. -->

</details>

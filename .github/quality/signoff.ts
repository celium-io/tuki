import { execFileSync } from "node:child_process";

const { BASE_SHA, HEAD_SHA, PR_AUTHOR } = process.env;
// GitHub sets the PR author, so a forged commit author alone cannot skip the check.
const dependabot = "dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>";
if (![BASE_SHA, HEAD_SHA].every((sha) => /^[a-f0-9]{40}$/.test(sha ?? ""))) {
  console.error("Missing or invalid pull request revisions.");
  process.exit(1);
}

// Check the contributor's branch, excluding the synthetic GitHub merge commit.
const commits = execFileSync(
  "git",
  [
    "log",
    "--no-show-signature",
    "-z",
    "--format=%H%x00%an <%ae>%x00%(trailers:key=Signed-off-by,valueonly,unfold)",
    BASE_SHA + ".." + HEAD_SHA,
    "--",
  ],
  { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
);
if (!commits) {
  console.error("No proposed commits to check.");
  process.exit(1);
}
const fields = commits.split("\0");
for (let i = 0; i < fields.length - 1; i += 3) {
  const [sha, author, trailers] = fields.slice(i, i + 3);
  if (!sha || !author || trailers === undefined) throw new Error("Incomplete commit metadata");
  if (PR_AUTHOR === "dependabot[bot]" && author === dependabot) continue;
  if (!trailers.split("\n").includes(author)) {
    console.error("Missing author sign-off on " + sha.slice(0, 12) + ". See CONTRIBUTING.md.");
    process.exitCode = 1;
  }
}

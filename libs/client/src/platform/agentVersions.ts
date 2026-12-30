import valid from "semver/functions/valid.js";
import gt from "semver/functions/gt.js";

export function stableVersion(version: string) {
  return valid(version) === version && !version.includes("-");
}

export function newerRelease(current: string, candidate: string) {
  // A changed vendor label has no reliable ordering. Offer it only for manual review.
  return valid(current) && valid(candidate) ? gt(candidate, current) : current !== candidate;
}

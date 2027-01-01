import { readFileSync } from "node:fs";

type Rule = {
  type: string;
  parameters?: { required_status_checks?: { context: string; integration_id: number }[] };
};

export function protectedQueue(rules: Rule[]) {
  if (!rules.some((rule) => rule.type === "merge_queue")) return false;
  const checks = rules
    .filter((rule) => rule.type === "required_status_checks")
    .flatMap((rule) => rule.parameters?.required_status_checks ?? []);
  return ["plan", "verify", "coverage", "mutations", "merge-ready"].every((name) =>
    checks.some((check) => check.context === name && check.integration_id === 15368),
  );
}

if (import.meta.main) {
  const rules = JSON.parse(readFileSync(0, "utf8"));
  if (protectedQueue(rules.flat())) console.log("queue=true");
}

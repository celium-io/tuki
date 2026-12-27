import type { WorkflowDefinition } from "@tuki/protocol";
export function starter(providers: string[], preferred: string): WorkflowDefinition {
  const first = providers.includes(preferred) ? preferred : providers[0];
  if (!first) return { name: "", trigger: { type: "manual" }, steps: [] };
  const second = providers.find((id) => id !== first) ?? first;
  return {
    name: "Review changes",
    trigger: { type: "manual" },
    steps: [
      {
        id: "review",
        run: {
          type: "agents",
          agents: [
            {
              provider: first,
              prompt: "Review the diff for bugs. Report findings without editing.",
            },
            { provider: second, prompt: "Review test coverage. Report gaps without editing." },
          ],
        },
      },
      {
        id: "decision",
        run: { type: "approval", question: "Send both reviews for a summary?" },
      },
      {
        id: "summary",
        run: {
          type: "agents",
          agents: [
            { provider: first, prompt: "Summarize the findings by priority.", inputs: ["review"] },
          ],
        },
      },
    ],
  };
}

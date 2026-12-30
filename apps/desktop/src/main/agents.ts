import { join } from "node:path";
import { z } from "zod";
import { localAgents } from "./detection.ts";
import {
  catalog,
  cliEnvironment,
  installed,
  managedInstall,
  registryUrl,
  type Agent,
  type ReportInstall,
  type NpmRuntime,
} from "./registry.ts";

const selection = z.discriminatedUnion("source", [
  z.object({
    source: z.literal("detected"),
    id: z.enum(["claude", "codex"]),
    adapter: z.boolean(),
    cli: z.boolean(),
  }),
  z.object({
    source: z.literal("registry"),
    id: z.string(),
    version: z.string(),
    provider: z.string(),
    installId: z.uuid().nullish(),
    automatic: z.boolean(),
  }),
]);

async function releases() {
  const response = await fetch(registryUrl, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error("Registry unavailable (" + response.status + ").");
  return catalog(await response.json());
}

export type AgentReview = {
  kind: "local" | "adapter" | "provider" | "automatic";
  name: string;
  details: [string, string][];
  missingChecksum?: boolean;
};

function localDetails(cli?: string, id?: string) {
  const details: AgentReview["details"] = [];
  if (cli) details.push(["Local CLI", cli]);
  if (cli && id === "claude") details.push(["Requires", "Claude Code 2.1.327 or newer"]);
  return details;
}

function downloadReview(
  entry: Agent,
  cli?: string,
  adapterFor?: { id: string; name: string },
): AgentReview {
  const { name, version, source, build, spec, runtime } = entry;
  const details: AgentReview["details"] = [
    [adapterFor ? "ACP adapter" : "Provider", name + " " + version],
    ["Source", source!],
    ...localDetails(cli, adapterFor?.id),
  ];
  if (runtime) details.push(["Runtime", runtime]);
  if (build) details.push(["Program", build.cmd]);
  if (spec?.args.length) details.push(["Arguments", JSON.stringify(spec.args)]);
  if (spec && Object.keys(spec.env).length)
    details.push(["Environment", JSON.stringify(spec.env, null, 2)]);
  return {
    name: adapterFor?.name ?? name,
    kind: adapterFor ? "adapter" : "provider",
    details,
    missingChecksum: !!build && !build.sha256,
  };
}

export function agents(folder: string, packaged?: NpmRuntime, search?: string[]) {
  const base = join(folder, "agents");
  let entries: Agent[] = [];
  return {
    async detect() {
      return (await localAgents(search)).map(({ id, name, cli, command }) => ({
        id,
        name,
        cli: !!cli,
        adapter: !!command,
      }));
    },
    async catalog() {
      entries = await releases();
      return entries.map(({ id, name, description, version, source, kind }) => ({
        id,
        name,
        description,
        version,
        source,
        kind,
      }));
    },
    async install(
      input: unknown,
      confirm: (review: AgentReview) => Promise<boolean>,
      report?: ReportInstall,
    ) {
      const choice = selection.parse(input);
      if (choice.source === "detected") {
        // Resolve in the main process again. Never execute paths from the renderer
        // or turn a stale "Use" action into permission to download an adapter.
        const agent = (await localAgents(search)).find((a) => a.id === choice.id);
        if (!agent || !!agent.command !== choice.adapter || !!agent.cli !== choice.cli)
          throw new Error("The available programs changed. Scan again and choose a provider.");
        const { id, name, command, cli, registry } = agent;
        if (command) {
          const details: AgentReview["details"] = [
            ["ACP adapter", command.join("\n")],
            ...localDetails(cli, id),
          ];
          if (!(await confirm({ name, kind: "local", details }))) return null;
          return {
            id,
            agent: { name, version: "Local", enabled: true, command, env: cliEnvironment(id, cli) },
          };
        }
        const entry = (await releases()).find((a) => a.id === registry);
        if (!entry?.source) throw new Error("No compatible adapter is available for " + name + ".");
        if (!(await confirm(downloadReview(entry, cli, agent)))) return null;
        return managedInstall(base, entry, undefined, packaged, id, cli, report);
      }
      const { id, version, installId, provider, automatic } = choice;
      const entry = entries.find((a) => a.id === id && a.version === version);
      if (!entry?.source) throw new Error("Refresh the registry and choose an available agent.");
      const prior = installId ? await installed(base, installId) : undefined;
      if ((prior && prior.id !== provider) || (automatic && !prior))
        throw new Error("This installation changed. Review the current version and try again.");
      if (!automatic && !(await confirm(downloadReview(entry, prior?.cli)))) return null;
      return managedInstall(
        base,
        entry,
        automatic ? prior?.installId : undefined,
        packaged,
        provider,
        prior?.cli,
        report,
      );
    },
  };
}

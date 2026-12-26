import type { ConfigChoice, ConfigOption } from "@tuki/protocol";

export function effortOption(options: ConfigOption[]) {
  return options.find((o) =>
    ["reasoning", "reasoning_effort", "thought_level", "effort"].includes(o.id),
  );
}

// Preserve the provider's ID and qualifiers when shortening family names.
function shortName(name: string) {
  const claude = /^claude[ -]([a-z]+)[ -](\d+)(?:[.-](\d+))?(.*)$/i.exec(name);
  if (claude?.[1]) {
    const [, , major, minor, variant] = claude;
    return capitalized(claude[1]) + " " + major + (minor ? "." + minor : "") + variant;
  }
  const gpt = /^gpt-(\d+(?:\.\d+)?)[ -]([a-z]+)(.*)$/i.exec(name);
  if (gpt?.[2] && !/^(mini|nano|pro|codex|chat|turbo)$/i.test(gpt[2]))
    return capitalized(gpt[2]) + " " + gpt[1] + gpt[3];
  return name;
}

function capitalized(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

const defaultSuffix = /\s*\((?:default(?:,? recommended)?|recommended)\)$/i;
const defaultAlias = /^default(?:\s*\(recommended\))?$/i;

export function isDefault(choice: ConfigChoice) {
  return (
    choice.id === "default" || defaultAlias.test(choice.name) || defaultSuffix.test(choice.name)
  );
}

export function displayName(choice: ConfigChoice) {
  const name = (choice.resolvedModel || choice.name || choice.id).trim();
  return defaultAlias.test(name) ? "Automatic" : shortName(name.replace(defaultSuffix, ""));
}

// Some adapters advertise both a default alias and its concrete model. A
// matching name is safe only when it identifies exactly one provider choice.
export function aliasTarget(choices: ConfigChoice[], alias: ConfigChoice) {
  const target = alias.resolvedModel?.trim();
  if (!target) return;
  const exact = choices.find((c) => c !== alias && c.id === target);
  if (exact) return exact;
  const matches = choices.filter((c) => c !== alias && displayName(c) === shortName(target));
  return matches.length === 1 ? matches[0] : undefined;
}

export function modelName(option: ConfigOption | undefined, id: string) {
  const choice = option?.choices.find((c) => c.id === id);
  if (!choice || !option) return defaultAlias.test(id) ? "Automatic" : id;
  const target = aliasTarget(option.choices, choice);
  if (target) return displayName(target);
  return displayName(choice);
}

// A prompt suggestion needs a few words, so a provider's smallest models suffice.
export function smallModel(choice: ConfigChoice) {
  return /\b(haiku|luna|mini|nano)\b/i.test(choice.id + " " + displayName(choice));
}

// ACP doesn't report a universal capability score. Rank recognizable families
// by tier and version. Ties retain release order, then the agent's own order.
export function modelRank(name: string) {
  const known = /^(?:fable|opus|sonnet|haiku|gpt|codex|gemini)\b/i.test(name);
  const version = known ? /\b(\d+)(?:[.-](\d+))?/.exec(name) : null;
  const tier = !known
    ? 0
    : /\bnano\b/i.test(name)
      ? 1
      : /\b(haiku|mini|flash|lite)\b/i.test(name)
        ? 2
        : /\b(fable|opus|pro|max|ultra)\b/i.test(name)
          ? 4
          : 3;
  return { tier, major: Number(version?.[1] ?? 0), minor: Number(version?.[2] ?? 0) };
}

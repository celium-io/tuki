import type { ConfigOption } from "@tuki/protocol";

export function optionChoices(option: ConfigOption) {
  if (option.id !== "fast") return option.choices;
  return option.choices.map((choice) => {
    const value = choice.id.toLowerCase();
    if (value === "false" || value === "off") return { ...choice, name: "Standard" };
    if (value === "true" || value === "on") return { ...choice, name: "Fast" };
    return choice;
  });
}

export function ConfigChoices({ option }: { option: ConfigOption }) {
  return Array.from(new Set(option.choices.map((c) => c.group))).map((group) => {
    const entries = option.choices
      .filter((c) => c.group === group)
      .map((choice) => (
        <option key={choice.id} value={choice.id}>
          {choice.name}
        </option>
      ));
    return group ? (
      <optgroup key={group} label={group}>
        {entries}
      </optgroup>
    ) : (
      entries
    );
  });
}

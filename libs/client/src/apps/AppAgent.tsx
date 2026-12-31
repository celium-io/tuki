import { useState } from "react";
import type { AppChat } from "@tuki/protocol";

export type Recipient = { agent: string; model: string };

// Keep the two composers independent. If an explicit choice disappears, require
// a new choice before sending the draft to a different agent or model.
export function useAppAgent(
  agents: AppChat["agents"] = {},
  saved: Recipient | undefined,
  remember: (value: Recipient) => void,
) {
  const [local, setLocal] = useState(saved);
  const choice = saved ?? local;
  function choose(value: Recipient) {
    setLocal(value);
    remember(value);
  }
  const names = Object.keys(agents);
  const agent = choice?.agent ?? names[0] ?? "";
  const models = agents[agent] ?? [];
  const model = choice?.model ?? models[0] ?? "";
  const valid = !!model && models.includes(model);
  const multiple = names.length > 1 || models.length > 1;
  function controls(label: "App" | "Builder", disabled: boolean) {
    return (
      <>
        <select
          aria-label={label + " agent"}
          disabled={disabled}
          value={agent}
          onChange={(event) => {
            const name = event.currentTarget.value;
            choose({ agent: name, model: agents[name]?.[0] ?? "" });
          }}
        >
          {!names.includes(agent) && <option disabled>{agent}</option>}
          {names.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <select
          aria-label={label + " model"}
          disabled={disabled || !models.length}
          value={model}
          onChange={(event) => choose({ agent, model: event.currentTarget.value })}
        >
          {!valid && <option disabled>{model}</option>}
          {models.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </>
    );
  }
  return { agent, model, valid, multiple, available: names.length > 0, controls };
}

import { useId, useRef, useState, type Ref } from "react";
import { ChevronDown } from "lucide-react";
import type { AppChat } from "@tuki/protocol";
import { ModelMenu } from "../chat/ModelPicker";
import { PromptInput, SendButton, useSendKeys } from "../chat/PromptInput";

export type Recipient = { agent: string; model: string };

// A draft must never silently switch to a different recipient.
export function appAgent(
  agents: AppChat["agents"] = {},
  choice: Recipient | undefined,
  choose: (value: Recipient) => void,
) {
  const providers = Object.keys(agents)
    .filter((name) => agents[name]?.length)
    .map((name) => ({ id: name, name }));
  const agent = choice?.agent ?? providers[0]?.name ?? "";
  const models = Object.hasOwn(agents, agent) ? agents[agent] : undefined;
  const model = choice?.model ?? models?.[0] ?? "";
  const valid = !!model && !!models?.includes(model);
  return { agent, model, valid, available: providers.length > 0, providers, agents, choose };
}

// Use the chat model menu with only the server's app choices. Never load a workspace session.
export function AppComposer({
  recipient,
  disabled,
  canSend,
  onSend,
  sendLabel,
  ref,
  ...input
}: {
  recipient: ReturnType<typeof appAgent>;
  disabled: boolean;
  canSend: boolean;
  onSend: () => void;
  sendLabel: string;
  ref?: Ref<HTMLTextAreaElement>;
} & Pick<React.ComponentProps<"textarea">, "aria-label" | "value" | "onChange" | "placeholder">) {
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const visibility = useState(false);
  const { providers, agents, agent, model, valid, choose } = recipient;
  const keys = useSendKeys();
  const rows = providers
    .flatMap((provider) =>
      (agents[provider.id] ?? []).map((name) => ({
        agent: provider,
        choice: { id: name, name },
        name,
        detail: providers.length > 1 ? provider.name : undefined,
        selected: agent === provider.id && model === name,
        disabled,
        select: () => choose({ agent: provider.id, model: name }),
      })),
    )
    .sort((a, b) => Number(b.selected) - Number(a.selected));
  return (
    <div className="composer" ref={anchor}>
      <div className="prompt-editor">
        <PromptInput
          {...keys}
          {...input}
          ref={ref}
          id={id}
          maxLength={12000}
          onSend={() => {
            if (canSend) onSend();
          }}
        />
      </div>
      {!valid && <small>Choose an available model.</small>}
      <div className="compose-tools row">
        <div className="spacer" />
        <ModelMenu
          anchor={anchor}
          promptId={id}
          visibility={visibility}
          provider={agent}
          selectedId={model}
          providers={providers}
          rows={rows}
          closeOnChoice
          trigger={{
            "aria-label": ["Select model", model, agent].filter(Boolean).join(", "),
            title: agent + " / " + model,
            disabled,
            children: (
              <>
                <span className="model-label">{valid ? model : "Select model"}</span>
                <ChevronDown className="model-chevron" aria-hidden />
              </>
            ),
          }}
        />
        <SendButton type="submit" aria-label={sendLabel} title={sendLabel} disabled={!canSend} />
      </div>
    </div>
  );
}

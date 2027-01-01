import { useId, useRef, useState, type Ref } from "react";
import { ChevronDown } from "lucide-react";
import type { AppChat } from "@tuki/protocol";
import * as Popover from "@radix-ui/react-popover";
import { ModelMenu, ModelMenuContent } from "../chat/ModelMenu";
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
  const [open, setOpen] = useState(false);
  const returnToPrompt = useRef(false);
  const { providers, agents, agent, model, valid, choose } = recipient;
  const keys = useSendKeys();
  const rows = providers
    .flatMap((provider) =>
      (agents[provider.id] ?? []).map((name) => ({
        agent: provider,
        choice: { id: name, name },
        name,
        selected: agent === provider.id && model === name,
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
        <Popover.Root
          open={open}
          onOpenChange={(next) => {
            if (next) returnToPrompt.current = false;
            setOpen(next);
          }}
        >
          <Popover.Anchor virtualRef={anchor} />
          <Popover.Trigger
            type="button"
            className="text-action provider"
            aria-label={["Select model", model, agent].filter(Boolean).join(", ")}
            title={agent + " / " + model}
            disabled={disabled}
          >
            <span className="model-label">{valid ? model : "Select model"}</span>
            <ChevronDown className="model-chevron" aria-hidden />
          </Popover.Trigger>
          <ModelMenuContent
            side="top"
            aria-label="Select model"
            promptId={id}
            returnToPrompt={returnToPrompt}
          >
            <ModelMenu
              provider={agent}
              selectedId={model}
              providers={providers}
              rows={rows}
              disabled={disabled}
              onDone={() => {
                returnToPrompt.current = true;
              }}
              onSelect={({ agent, choice }) => {
                choose({ agent: agent.id, model: choice.id });
                returnToPrompt.current = true;
                setOpen(false);
              }}
            />
          </ModelMenuContent>
        </Popover.Root>
        <SendButton type="submit" aria-label={sendLabel} title={sendLabel} disabled={!canSend} />
      </div>
    </div>
  );
}

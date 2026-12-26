import * as Dialog from "@radix-ui/react-dialog";
import type { AgentAccountStatus } from "@tuki/protocol";
import { useState, type ReactNode } from "react";
import type { AgentAccount, InstalledAgent } from "../platform/session";
import { useHost } from "../host/host";

function AccountForm({
  title,
  description,
  submit,
  busy,
  danger,
  blocked = false,
  children,
  onSubmit,
  close,
}: {
  title: string;
  description: string;
  submit: string;
  busy: string;
  danger?: boolean;
  blocked?: boolean;
  children?: ReactNode;
  onSubmit: () => Promise<void>;
  close: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run() {
    if (pending || blocked) return;
    setPending(true);
    setError("");
    try {
      await onSubmit();
    } catch (reason) {
      setPending(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !pending && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog account-dialog"
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description>{description}</Dialog.Description>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void run();
            }}
          >
            <fieldset disabled={pending}>{children}</fieldset>
            {error && (
              <p className="danger" role="alert">
                {error}
              </p>
            )}
            <div className="row">
              <Dialog.Close type="button" className="soft-btn" disabled={pending}>
                Cancel
              </Dialog.Close>
              <button
                type="submit"
                className={danger ? "soft-btn danger" : "primary-btn"}
                disabled={pending || blocked}
              >
                {pending ? busy : submit}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function NameField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label>
      Name
      <input
        dir="auto"
        placeholder="Work"
        maxLength={40}
        required
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export function AddAccount({
  agent,
  onAdded,
  close,
}: {
  agent: AgentAccount;
  onAdded: (id: string) => void;
  close: () => void;
}) {
  const host = useHost();
  const [name, setName] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [own, setOwn] = useState(false);
  const [folder, setFolder] = useState<string>();
  async function choose() {
    setFolder((await host.platform.chooseFolder?.()) ?? folder);
  }
  return (
    <AccountForm
      title={`Add a ${agent.agentName} account`}
      description={
        agent.preview
          ? "Preview tested with simulated accounts only. A shared sign-in or API key can send messages under the wrong account. Check the active account before sending."
          : "It uses the installed agent with its own sign-in, settings and history."
      }
      submit="Add and sign in"
      busy="Adding…"
      blocked={!name.trim() || (own && !folder) || (!!agent.preview && !accepted)}
      close={close}
      onSubmit={async () => {
        const id = await host.platform.remote.request<string>({
          type: "addAgentAccount",
          agent: agent.agent,
          name: name.trim(),
          folder: own ? folder! : null,
          ...(agent.preview && { preview: accepted }),
        });
        onAdded(id);
      }}
    >
      <NameField value={name} onChange={setName} />
      <div role="radiogroup" aria-label="Account folder" className="account-folder">
        <label>
          <input type="radio" name="folder" checked={!own} onChange={() => setOwn(false)} />
          <span>
            Create a new folder
            <small>Starts without your {agent.agentName} settings, skills or history.</small>
          </span>
        </label>
        <label>
          <input type="radio" name="folder" checked={own} onChange={() => setOwn(true)} />
          <span>
            Use a folder I already have
            <small>
              {agent.preview
                ? "Check the active sign-in after opening it."
                : "Keeps the sign-in, settings and history in it."}
            </small>
          </span>
        </label>
      </div>
      {own && (
        <div className="account-path">
          <code>{folder ?? "No folder chosen"}</code>
          <button type="button" className="soft-btn" onClick={() => void choose()}>
            Choose folder
          </button>
        </div>
      )}
      {agent.preview && (
        <>
          {agent.layout === "xdg" && (
            <p>
              Use a folder with separate data, config, state and cache folders. Commands the agent
              runs inherit these locations and may use different settings.
            </p>
          )}
          {agent.layout === "gemini" && (
            <p>
              Choose the folder containing .gemini. The system keychain may still share a sign-in.
            </p>
          )}
          <label className="account-check">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(event) => setAccepted(event.target.checked)}
            />
            Try multiple accounts for {agent.agentName} in preview
          </label>
        </>
      )}
    </AccountForm>
  );
}

export function RenameAccount({
  account,
  status,
  close,
}: {
  account: InstalledAgent & { account: AgentAccount };
  status?: AgentAccountStatus;
  close: () => void;
}) {
  const host = useHost();
  const { agentName, name: saved, revision } = account.account;
  const [name, setName] = useState(saved);
  return (
    <AccountForm
      title={`Rename ${saved}`}
      description={`The name appears beside ${agentName} once it has more than one account.`}
      submit="Save"
      busy="Saving…"
      blocked={!name.trim() || name.trim() === saved}
      close={close}
      onSubmit={async () => {
        await host.platform.remote.request({
          type: "renameAgentAccount",
          id: account.id,
          revision,
          name: name.trim(),
        });
        close();
      }}
    >
      <NameField value={name} onChange={setName} />
      <p>
        {status?.folder ? (
          <>
            Account folder: <code>{status.folder}</code>
          </>
        ) : (
          `This account uses the regular ${agentName} settings on this computer.`
        )}
      </p>
    </AccountForm>
  );
}

export function RemoveAccount({
  account,
  status,
  close,
}: {
  account: InstalledAgent & { account: AgentAccount };
  status?: AgentAccountStatus;
  close: () => void;
}) {
  const host = useHost();
  const [deleteFolder, setDelete] = useState(false);
  const { agentName, name, revision } = account.account;
  return (
    <AccountForm
      title={`Remove ${name}?`}
      description={`Conversations stay readable, but can’t continue with this account. Sign out first if ${agentName} should forget the sign-in.`}
      submit="Remove account"
      busy="Removing…"
      danger
      close={close}
      onSubmit={async () => {
        await host.platform.remote.request({
          type: "removeAgentAccount",
          id: account.id,
          revision: revision!,
          deleteFolder,
        });
        close();
      }}
    >
      {status?.managed ? (
        <label className="account-check">
          <input
            type="checkbox"
            checked={deleteFolder}
            onChange={(event) => setDelete(event.target.checked)}
          />
          <span>
            Also delete its folder
            <small>
              Permanently deletes this account’s {agentName} settings, skills and history.
            </small>
          </span>
        </label>
      ) : (
        <p>Its folder stays on this computer.</p>
      )}
      {status?.folder && <code>{status.folder}</code>}
    </AccountForm>
  );
}

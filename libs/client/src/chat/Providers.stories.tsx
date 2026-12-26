import { expect, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { AgentAccount } from "./AgentAccount";
import { ModelProviders } from "./SessionDialogs";
import { useChats } from "./store";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chat,
  noop,
  request,
  threadCommand,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

const currentProvider = { apiType: "openai", baseUrl: "https://example.org/v1" };
const providerTarget = { provider: thread.provider, sessionId: "root" };
function updateProviders(
  active: boolean,
  providersRevision: string | null = active ? "active" : "inactive",
) {
  const providers = JSON.stringify([
    { providerId: "primary", required: true, current: currentProvider },
    { providerId: "local", required: false, current: active ? currentProvider : null },
  ]);
  useChats.setState({ chats: { demo: { ...chat, providers, providersRevision } } });
}

export const Providers = meta.story({
  render: () => <ModelProviders thread={thread} />,
  play: async ({ canvas, userEvent }) => {
    updateProviders(false);
    await userEvent.click(canvas.getByText("Model providers"));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        threadCommand({ type: "manageProviders", ...providerTarget, action: "list", data: null }),
      ),
    );
    const id = canvas.getByLabelText("Provider ID");
    const config = canvas.getByLabelText("Provider configuration");
    const button = (name: string) => canvas.getByRole("button", { name });
    await userEvent.type(id, "primary");
    await expect(button("Disable provider")).toBeDisabled();
    await userEvent.clear(id);
    await userEvent.type(id, "local");
    await expect(button("Disable provider")).toBeDisabled();
    await userEvent.click(button("Update provider"));
    await expect(canvas.getByRole("alert")).toHaveTextContent("Provide apiType and baseUrl");
    await expect(canvas.queryByRole("status")).toBeNull();
    const data = { ...currentProvider, headers: { "X-Route": "team" } };
    await userEvent.click(config);
    await userEvent.paste(JSON.stringify(data));
    await userEvent.click(button("Update provider"));
    await expect(canvas.getByRole("status")).toHaveTextContent("Update local for this agent?");
    await expect(config).toHaveAttribute("readonly");
    await userEvent.click(button("Cancel"));
    await expect(request).toHaveBeenCalledTimes(1);
    await expect(config).toHaveValue(JSON.stringify(data));
    await userEvent.click(button("Update provider"));
    await userEvent.click(button("Confirm update"));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({
        type: "manageProviders",
        ...providerTarget,
        revision: "inactive",
        action: "set",
        data: JSON.stringify({ ...data, providerId: "local" }),
      }),
    );
    await expect(config).toHaveValue("");
    await expect(canvas.queryByRole("alert")).toBeNull();
    updateProviders(true);
    await userEvent.type(id, "local");
    await userEvent.click(button("Disable provider"));
    await expect(canvas.getByRole("status")).toHaveTextContent("Disable local for this agent?");
    await userEvent.click(button("Cancel"));
    await expect(request).toHaveBeenCalledTimes(2);
    await userEvent.click(button("Disable provider"));
    updateProviders(true, null);
    await waitFor(() => expect(button("Disable provider")).toBeDisabled());
    await expect(button("Update provider")).toBeDisabled();
    await expect(canvas.getByText(/Reopen Model providers/)).toBeVisible();
    await expect(canvas.queryByText("Confirm disable")).toBeNull();
    await expect(id).toHaveValue("local");
    updateProviders(true, "refreshed");
    await waitFor(() => expect(button("Disable provider")).toBeEnabled());
    await userEvent.click(button("Disable provider"));
    updateProviders(false);
    await waitFor(() => expect(button("Disable provider")).toBeDisabled());
    await expect(canvas.queryByText("Confirm disable")).toBeNull();
    updateProviders(true);
    await waitFor(() => expect(button("Disable provider")).toBeEnabled());
    await expect(request).toHaveBeenCalledTimes(2);
    await userEvent.click(button("Disable provider"));
    await userEvent.click(button("Confirm disable"));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({
        type: "manageProviders",
        ...providerTarget,
        revision: "active",
        action: "disable",
        data: "local",
      }),
    );
    updateProviders(false);
    await waitFor(() => expect(button("Disable provider")).toBeDisabled());
  },
});

// A native disclosure can expose labels before its controls accept focus.
async function focusProviderInput(name: string) {
  const input = await within(document.body).findByRole("textbox", { name });
  const opening = input.closest("details")!.getAnimations({ subtree: true });
  await Promise.allSettled(opening.map((animation) => animation.finished));
  await waitFor(() => {
    input.focus();
    expect(input).toHaveFocus();
  });
  return input;
}

export const ProviderUpdateReview = meta.story({
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async ({ userEvent }) => {
    const body = within(document.body);
    await userEvent.click(await body.findByText("Model providers"));
    const id = await focusProviderInput("Provider ID");
    await userEvent.type(id, "local");
    await expect(id).toHaveValue("local");
    const config = await focusProviderInput("Provider configuration");
    await userEvent.paste(JSON.stringify(currentProvider));
    await expect(config).toHaveValue(JSON.stringify(currentProvider));
    await userEvent.click(body.getByText("Update provider"));
    await expect(await body.findByRole("status")).toHaveTextContent("Update local for this agent?");
    await expect(body.getByText("Confirm update")).toBeVisible();
    await expect(body.getByText("Cancel")).toHaveFocus();
  },
});

export const ProviderDisableReview = meta.story({
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async ({ userEvent }) => {
    updateProviders(true);
    const body = within(document.body);
    await userEvent.click(await body.findByText("Model providers"));
    const id = await focusProviderInput("Provider ID");
    await userEvent.type(id, "local");
    await expect(id).toHaveValue("local");
    await userEvent.click(body.getByText("Disable provider"));
    await expect(await body.findByRole("status")).toHaveTextContent(
      "Disable local for this agent?",
    );
    await expect(body.getByText("Confirm disable")).toBeVisible();
    await expect(body.getByText("Cancel")).toHaveFocus();
  },
});

export const ProviderInvalid = meta.story({
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async ({ userEvent }) => {
    const body = within(document.body);
    await userEvent.click(await body.findByText("Model providers"));
    const id = await focusProviderInput("Provider ID");
    await userEvent.type(id, "local");
    await expect(id).toHaveValue("local");
    await userEvent.click(body.getByText("Update provider"));
    await expect(await body.findByRole("alert")).toHaveTextContent("Provide apiType and baseUrl");
    await expect(body.queryByText("Confirm update")).toBeNull();
  },
});
export const ProvidersUnavailable = meta.story({
  render: () => <ModelProviders thread={{ ...thread, id: "disconnected" }} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Model providers"));
    await expect(
      canvas.getByText(/Requires an agent with provider management enabled/),
    ).toBeVisible();
    await expect(canvas.queryByLabelText("Provider ID")).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Disable provider" })).toBeNull();
  },
});

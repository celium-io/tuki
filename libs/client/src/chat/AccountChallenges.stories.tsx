import { expect, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { AgentAccount } from "./AgentAccount";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  noop,
  unavailableAccount,
  accountRequest,
  setup,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const PreviewAccount = meta.story({
  render: () => <AgentAccount thread={setup} close={noop} />,
  play: async ({ userEvent }) => {
    const body = within(document.body);
    await expect(await body.findByText(/36% used/)).toBeVisible();
    await userEvent.click(body.getByText("Sign in"));
    await waitFor(() =>
      expect(accountRequest).toHaveBeenCalledWith(expect.anything(), {
        type: "account",
        method: "login",
        logout: false,
      }),
    );
    await userEvent.click(await body.findByText("Sign out"));
    await userEvent.click(body.getByText("Cancel sign out"));
    await expect(accountRequest).toHaveBeenCalledTimes(2);
    await userEvent.click(body.getByText("Sign out"));
    accountRequest.mockResolvedValueOnce({ ...unavailableAccount, state: "signed_out" });
    await userEvent.click(body.getByText("Confirm sign out"));
    await expect(await body.findByText("signed out")).toBeVisible();
    await expect(body.queryByText("Sign out")).toBeNull();
    await waitFor(() =>
      expect(accountRequest).toHaveBeenCalledWith(expect.anything(), {
        type: "account",
        method: null,
        logout: true,
      }),
    );
  },
});

export const AccountSignOutReview = meta.story({
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async ({ userEvent }) => {
    const body = within(document.body);
    await userEvent.click(await body.findByText("Sign out"));
    await expect(body.getByText("Confirm sign out")).toBeEnabled();
    await expect(body.getByText("Cancel sign out")).toHaveFocus();
    await expect(accountRequest).toHaveBeenCalledTimes(1);
  },
});

const accountChallenge = {
  type: "question" as const,
  requestId: "challenge",
  message: "Confirm sign-in",
  schema: null,
  url: "https://example.org/login",
};

export const AccountChallenge = meta.story({
  beforeEach() {
    accountRequest.mockResolvedValueOnce(accountChallenge);
  },
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async () => {
    const body = within(document.body);
    await expect(await body.findByText("Confirm sign-in")).toBeVisible();
    await expect(body.getByText("Accept")).toBeEnabled();
    await expect(body.getByText("Decline")).toBeEnabled();
    await expect(body.queryByText("Sign out")).toBeNull();
  },
});

export const AccountQuestion = meta.story({
  beforeEach() {
    accountRequest.mockResolvedValueOnce(accountChallenge);
  },
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async ({ userEvent }) => {
    const body = within(document.body);
    await userEvent.click(await body.findByText("Accept"));
    await expect(await body.findByText(/36% used/)).toBeVisible();
    await expect(accountRequest).toHaveBeenLastCalledWith(accountRequest.mock.calls[0]![0], {
      type: "answer",
      requestId: "challenge",
      action: "accept",
      content: null,
    });
  },
});

/**
 * Sections that moved, as page → old section → where it is now. A browser never sends the part
 * after # to the server, so the page itself forwards an old link. Pages that moved as a whole
 * go in public/_redirects.
 */
export const moved: Record<string, Record<string, string>> = {
  "agents/delegation": {
    "let-the-agent-start-work": "/agents/delegation#_top",
    "review-a-proposal": "/agents/delegation#_top",
    "track-task-dependencies": "/guides/board",
  },
  "agents/permissions": {
    "disconnect-idle-agents": "/agents/sessions#disconnect-idle-agents",
  },
  "agents/setup": {
    "change-speed-and-approvals": "/agents/models#change-speed-and-approvals",
    "choose-a-model-or-mode": "/agents/models#choose-a-model-or-mode",
    "sort-models-by-coding-score": "/agents/models#sort-models-by-coding-score",
    "try-multiple-accounts-in-preview": "/agents/models#try-multiple-accounts-in-preview",
    "use-more-than-one-account": "/agents/models#use-more-than-one-account",
  },
  "desktop-and-web": {
    "list-projects-from-another-computer": "/guides/computers#link-two-computers",
    "remove-a-link": "/guides/computers#remove-a-link",
    "reopen-a-conversation": "/desktop-and-web#after-a-restart",
    "start-a-remote-thread": "/guides/computers#start-a-remote-thread",
    "switch-computers": "/guides/computers#switch-computers",
  },
  "guides/files-and-git": {
    "create-rename-or-delete-a-file": "/guides/files#create-rename-or-delete-a-file",
    "edit-a-file": "/guides/files#edit-a-file",
    "inspect-a-file": "/guides/files#find-a-file",
    "resume-a-diff-review": "/guides/files-and-git#read-each-change",
  },
  "guides/github": {
    "reply-to-a-review-thread": "/guides/reviews#reply-to-a-review-thread",
    "resolve-a-discussion": "/guides/reviews#resolve-a-discussion",
    "review-and-merge": "/guides/reviews#review-and-merge",
    "start-a-line-discussion": "/guides/reviews#start-a-line-discussion",
  },
  "guides/headless": {
    "link-two-hosts": "/reference/cli#link-two-hosts",
    "manage-projects-and-agents": "/reference/cli#manage-projects-and-agents",
    "private-lan": "/guides/headless#choose-how-to-connect",
    "recover-an-interrupted-update": "/reference/cli#recover-an-interrupted-update",
    tailscale: "/guides/headless#choose-how-to-connect",
    "update-the-cli": "/reference/cli#update-the-cli",
  },
  "guides/messages": {
    "change-or-turn-off-dictation": "/guides/dictation#turn-it-off",
    "choose-where-suggestions-come-from": "/guides/prompts#choose-where-suggestions-come-from",
    "comment-on-plan-steps": "/guides/plans",
    "dictate-a-message": "/guides/dictation",
    "find-a-pull-request-by-title": "/guides/messages#add-files-pull-requests-and-skills",
    "fix-names-and-tidy-up": "/guides/dictation#teach-it-your-words",
    "follow-the-reply": "/guides/messages#follow-the-work",
    "insert-a-pull-request": "/guides/messages#add-files-pull-requests-and-skills",
    "keep-a-good-prompt": "/guides/prompts#save-a-prompt-for-later",
    "pin-phrases-you-use-often": "/guides/prompts#pin-phrases-you-use-often",
    "prepare-a-prompt": "/guides/messages#quote-code-or-a-reply",
    "review-a-suggested-follow-up": "/guides/prompts#use-a-suggested-follow-up",
    "share-a-prompt-link": "/guides/prompts#share-a-prompt-link",
    "start-threads-from-a-numbered-reply": "/guides/threads#start-threads-from-a-numbered-reply",
    "use-commands-and-skills": "/guides/messages#add-files-pull-requests-and-skills",
  },
  "guides/phone": {
    "apple-watch-and-wear-os": "/guides/watch",
  },
  "guides/project-actions": {
    "set-up-or-clean-up-a-worktree": "/guides/worktrees#set-up-or-clean-up-a-worktree",
    "track-another-repository": "/guides/remotes#track-another-repository",
  },
  "guides/projects": {
    "save-project-context": "/agents/context-unifier#save-project-context",
    "work-in-another-folder": "/agents/context-unifier#work-in-another-folder",
  },
  "guides/queue": {
    "recover-after-a-failed-save": "/troubleshooting#agents-and-messages",
  },
  "guides/remotes": {
    "compare-and-merge-branches": "/guides/merge",
    "resolve-a-merge": "/guides/merge#resolve-a-merge",
  },
  "guides/settings": {
    "choose-a-default-provider": "/guides/settings#choose-a-default-model",
  },
  "guides/threads": {
    "move-or-hide-sections": "/guides/threads#see-every-project-in-home",
    "open-tools-in-a-narrow-pane": "/guides/threads#thread-details",
    "return-to-a-recent-thread": "/guides/threads#find-the-right-thread",
    "save-a-copy": "/guides/threads#archive-or-delete",
    "search-project-messages": "/guides/threads#find-the-right-thread",
  },
  "guides/workflows": {
    "recover-or-stop-a-run": "/guides/workflows#stop-a-run",
    "reuse-a-workflow": "/guides/workflows#build-your-own-steps",
    "sign-a-webhook": "/reference/configuration#sign-a-webhook",
  },
  nightly: {
    update: "/nightly#update-or-uninstall",
  },
  quickstart: {
    "install-dependencies": "/nightly#run-from-source",
    "install-the-desktop-app": "/nightly#check-and-install",
    "prepare-your-computer": "/nightly#run-from-source",
    "run-from-source": "/nightly#run-from-source",
    "start-tuki": "/nightly#run-from-source",
    "your-first-chat": "/quickstart#_top",
  },
};

import {
  CircleCheck,
  CircleX,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  MessageSquare,
  MessageSquareWarning,
} from "lucide-react";
import type { Thread } from "../model/model";
import { pullStatus } from "../model/pullStatus";
import "./pull-status.css";

const icons = {
  open: GitPullRequest,
  failed: CircleX,
  changes: MessageSquareWarning,
  review: MessageSquare,
  ready: CircleCheck,
  merged: GitMerge,
  closed: GitPullRequestClosed,
};

export function PullStatus({ thread }: { thread: Thread }) {
  const pull = pullStatus(thread.githubLinks);
  if (!pull) return null;
  const Icon = icons[pull.state];
  return (
    <Icon role="img" aria-label={pull.label} className="pull-status" data-state={pull.state}>
      <title>{pull.label}</title>
    </Icon>
  );
}

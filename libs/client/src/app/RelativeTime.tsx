import { useTimeAgo } from "./timeAgo";

export function RelativeTime({ timestamp }: { timestamp: number }) {
  return <time dateTime={new Date(timestamp).toISOString()}>{useTimeAgo(timestamp)}</time>;
}

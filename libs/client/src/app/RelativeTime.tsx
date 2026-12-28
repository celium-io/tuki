import { useTimeAgo } from "./timeAgo";

export function RelativeTime({ timestamp }: { timestamp: number }) {
  return <time dateTime={new Date(timestamp).toISOString()}>{useTimeAgo(timestamp)}</time>;
}

export function WakeTime({ until }: { until: number }) {
  const date = new Date(until);
  return (
    <time title={"Wakes " + date.toLocaleString()} dateTime={date.toISOString()}>
      {date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })}
    </time>
  );
}

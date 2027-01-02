import { useTimeAgo } from "./timeAgo";

export function RelativeTime({ timestamp }: { timestamp: number }) {
  return <time dateTime={new Date(timestamp).toISOString()}>{useTimeAgo(timestamp)}</time>;
}

export function WakeTime({ until }: { until: number | null }) {
  if (until === null) return <small className="wake-label">Until I wake it</small>;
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

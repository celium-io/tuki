import { type LucideIcon } from "lucide-react";

export function IconButton({
  title,
  tooltip,
  icon: Icon,
  run,
  active,
}: {
  title: string;
  icon: LucideIcon;
  run: () => void;
  active?: boolean;
  tooltip?: string;
}) {
  return (
    <button
      className="icon"
      title={tooltip ?? title}
      aria-label={title}
      aria-pressed={active}
      onClick={run}
    >
      <Icon />
    </button>
  );
}

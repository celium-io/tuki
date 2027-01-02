import { CircleHelp, TriangleAlert } from "lucide-react";

export function SettingHelp({
  label,
  text,
  warning = false,
}: {
  label: string;
  text: string;
  warning?: boolean;
}) {
  return (
    <button
      type="button"
      className="icon setting-help"
      aria-label={warning ? label + " warning" : "About " + label}
      data-tooltip={text}
      data-help=""
      aria-description={text}
    >
      {warning ? (
        <TriangleAlert className="setting-warning" aria-hidden="true" />
      ) : (
        <CircleHelp aria-hidden="true" />
      )}
    </button>
  );
}

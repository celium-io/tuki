import { memo } from "react";

export const PatchExcerpt = memo(function PatchExcerpt({
  text,
  label,
}: {
  text: string;
  label: string;
}) {
  // Keep the whole patch selectable without mounting a node for every short line.
  const lines = text.split(/(?<=\n)/, 2001);
  return (
    <pre className="ws-patch" tabIndex={0} role="region" aria-label={label}>
      {lines.length > 2000
        ? text
        : lines.map((line, index) => (
            <span key={index} data-sign={line[0]}>
              {line}
            </span>
          ))}
    </pre>
  );
});

import { memo } from "react";

export const PatchExcerpt = memo(function PatchExcerpt({
  text,
  label,
}: {
  text: string;
  label: string;
}) {
  return (
    <pre className="ws-patch" tabIndex={0} role="region" aria-label={label}>
      {text.split(/(?<=\n)/).map((line, index) => (
        <span key={index} data-sign={line[0]}>
          {line}
        </span>
      ))}
    </pre>
  );
});

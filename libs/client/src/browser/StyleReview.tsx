import { z } from "zod";

const length = z.number().min(0).max(512).optional().catch(undefined);
const color = z
  .string()
  .regex(/^#[\da-f]{6}$/i)
  .optional()
  .catch(undefined);
const style = z.object({
  fontSize: length,
  paddingTop: length,
  paddingRight: length,
  paddingBottom: length,
  paddingLeft: length,
  borderRadius: length,
  color,
  backgroundColor: color,
});
type Values = z.infer<typeof style>;
export type Adjustment = { original: Values; edits: Values[] };

export function adjustment(raw: string): Adjustment {
  const original = style.parse(JSON.parse(raw));
  if (!Object.values(original).some((v) => v !== undefined))
    throw new Error("No editable properties");
  return { original, edits: [] };
}

const names = {
  fontSize: "Font size",
  paddingTop: "Top padding",
  paddingRight: "Right padding",
  paddingBottom: "Bottom padding",
  paddingLeft: "Left padding",
  borderRadius: "Corner radius",
  color: "Text color",
  backgroundColor: "Background color",
};
const keys = Object.keys(names) as (keyof Values)[];
function display(value: string | number | undefined) {
  return typeof value === "number" ? value + "px" : value;
}
export function changes(review?: Adjustment) {
  const edited = review?.edits.at(-1);
  if (!review || !edited) return [];
  return keys
    .filter((key) => edited[key] !== review.original[key])
    .map(
      (key) =>
        names[key] +
        " from " +
        (display(review.original[key]) ?? "unset") +
        " to " +
        display(edited[key]),
    );
}

export function StyleReview({
  review,
  sample,
  disabled,
  update,
}: {
  review: Adjustment;
  sample: string;
  disabled: boolean;
  update: (review: Adjustment) => void;
}) {
  const { original, edits } = review;
  const current = edits.at(-1) ?? original;
  const diff = changes(review);
  return (
    <fieldset className="bp-adjust" disabled={disabled}>
      <legend>Adjust</legend>
      <p>Local sample. The page and files stay unchanged.</p>
      <div className="bp-style-sample">
        <span style={current}>{sample}</span>
      </div>
      {keys.map((key) => {
        const value = current[key];
        const paint = key === "color" || key === "backgroundColor";
        return (
          <label key={key}>
            {names[key]}
            {paint ? "" : " (px)"}
            <input
              type={paint ? "color" : "number"}
              min={0}
              max={512}
              step="any"
              value={value ?? (paint ? "#ffffff" : "")}
              onChange={(event) => {
                const next = paint ? event.target.value : event.target.valueAsNumber;
                if (typeof next === "number" && !(next >= 0 && next <= 512)) return;
                update({ original, edits: [...edits.slice(-49), { ...current, [key]: next }] });
              }}
            />
          </label>
        );
      })}
      <button
        disabled={!edits.length}
        onClick={() => update({ original, edits: edits.slice(0, -1) })}
      >
        Undo
      </button>
      <button disabled={!edits.length} onClick={() => update({ original, edits: [] })}>
        Reset
      </button>
      {diff.length > 0 && (
        <ul>
          {diff.map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

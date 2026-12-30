import type { AppField, AppRecords, AppRow, AppValue } from "@tuki/protocol";

// Copies of one row share a reference. Expand only ambiguous UUID prefixes.
export function recordReferences(ids: Iterable<string>) {
  const references = new Map<string, string>();
  const first = new Map<string, string>();
  for (const id of ids) {
    if (references.has(id)) continue;
    const prefix = id.slice(0, 8);
    const other = first.get(prefix);
    if (other) {
      references.set(other, other);
      references.set(id, id);
    } else {
      first.set(prefix, id);
      references.set(id, prefix);
    }
  }
  return references;
}

export function formatAmount(value: number) {
  const digits = Math.abs(value).toString().padStart(3, "0");
  return (value < 0 ? "-" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
}

function parse(field: AppField, input: string): AppValue {
  const type = field.kind.type;
  if (type === "references") return input.split(",").map((id) => id.trim());
  if (type === "integer" || type === "money") {
    const valid = type === "money" ? /^-?\d+(\.\d{1,2})?$/ : /^-?\d+$/;
    const [whole, fraction = ""] = input.split(".");
    const value = type === "money" ? Number(whole + fraction.padEnd(2, "0")) : Number(input);
    if (!valid.test(input) || !Number.isSafeInteger(value))
      throw Error(
        "Enter a valid " +
          (type === "money" ? "price with up to two decimal places" : "whole number") +
          " for " +
          field.label +
          ".",
      );
    return value;
  }
  return input;
}

// Send only the fields that changed. A missing optional field is different from false.
export function edit(fields: AppField[], form: FormData, row?: AppRow): AppRecords {
  const set: Record<string, AppValue> = Object.create(null);
  const clear: string[] = [];
  for (const field of fields) {
    const { id, kind } = field;
    const before = row && Object.hasOwn(row.fields, id) ? row.fields[id] : undefined;
    if (kind.type === "boolean") {
      const checked = form.has(id);
      if (checked !== before && (checked || before !== undefined || field.required))
        set[id] = checked;
      continue;
    }
    const text = String(form.get(id) ?? "");
    // Browsers normalize line endings in textareas. Preserve untouched stored text verbatim.
    if (
      kind.type === "text" &&
      typeof before === "string" &&
      text === before.replace(/\r\n?/g, "\n")
    )
      continue;
    if (!text.trim()) {
      if (field.required) throw Error("Enter " + field.label + ".");
      if (before !== undefined) clear.push(id);
      continue;
    }
    const value = parse(field, text);
    if (JSON.stringify(before) !== JSON.stringify(value)) set[id] = value;
  }
  if (!row) return { type: "create", fields: set };
  if (!clear.length && !Object.keys(set).length) throw Error("Change a field before saving.");
  return { type: "edit", row: { id: row.id, revision: row.revision }, set, clear };
}

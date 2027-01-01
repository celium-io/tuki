interface Choices {
  enum?: string[];
  enumNames?: string[];
  oneOf?: { const: string; title: string }[];
  anyOf?: { const: string; title: string }[];
}
export interface Field extends Choices {
  type: string;
  default?: string | string[] | number | boolean;
  title?: string;
  description?: string;
  format?: string;
  items?: Choices;
  minimum?: number | string;
  maximum?: number | string;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
}
interface Schema {
  properties: Record<string, Field>;
  required?: string[];
}

export const precisionError =
  "Use a newer browser to answer this question without rounding large integers.";

// A choice and its optional custom answer represent one question. Keep the
// original field names when sending, including a note alongside a choice.
export function questionProgress(schema: Schema, data: FormData) {
  const { properties, required } = schema;
  const remaining: string[] = [];
  let total = 0;
  const answered = (name: string) => data.getAll(name).some((value) => String(value).trim());
  function companion(name: string) {
    const field = properties[name];
    const other = name + "_custom";
    const custom = properties[other];
    return /^question_\d+$/.test(name) &&
      (field?.oneOf || field?.anyOf || field?.enum || field?.items) &&
      custom?.type === "string" &&
      !custom.enum &&
      !custom.oneOf &&
      !custom.anyOf &&
      !custom.format &&
      !required?.includes(other)
      ? other
      : undefined;
  }
  for (const name of Object.keys(properties)) {
    if (name.endsWith("_custom") && companion(name.slice(0, -7))) continue;
    total++;
    const other = companion(name);
    if (
      !answered(name) &&
      !(other && answered(other)) &&
      !(
        required?.includes(name) &&
        properties[name]?.type === "array" &&
        !properties[name]?.minItems
      )
    )
      remaining.push(name);
  }
  return { total, remaining };
}

export function parseSchema(schema: string): Schema | null {
  // ACP integer bounds and defaults are signed 64-bit values. The reviver's
  // source is the original JSON token, before conversion to a JS number.
  let supported = true;
  const result = JSON.parse(
    schema,
    function (this: Field, _key, value, context?: { source: string }) {
      if (this.type === "integer" && typeof value === "number" && !Number.isSafeInteger(value)) {
        if (!context?.source) supported = false;
        return context?.source;
      }
      return value;
    },
  );
  return supported ? result : null;
}

export function formAnswer(
  schema: Schema,
  data: FormData,
  files?: Map<string, File[]>,
): { error: string } | { content: string } {
  const result = new Map<string, unknown>();
  for (const [name, field] of Object.entries(schema.properties)) {
    const values = data.getAll(name).map(String);
    const required = schema.required?.includes(name);
    const label = field.title ?? name;
    if (field.type === "array") {
      if (!required && !values.length) continue;
      if (values.length < (field.minItems ?? 0) || values.length > (field.maxItems ?? Infinity))
        return { error: "Check the number of selections for " + label };
      result.set(name, values);
      continue;
    }
    const value = values[0];
    if (files?.get(name)?.length && field.type === "string") {
      if (value?.trim()) result.set(name, value);
      continue;
    }
    if (!value?.trim() && required) return { error: "Complete all required fields." };
    if (!value?.trim()) continue;
    // Browsers skip native length validation for programmatically restored values.
    if (field.type === "string" && (field.minLength != null || field.maxLength != null)) {
      const length = Array.from(value).length;
      if (field.minLength != null && length < field.minLength)
        return { error: "Enter at least " + field.minLength + " characters for " + label };
      if (field.maxLength != null && length > field.maxLength)
        return { error: "Enter at most " + field.maxLength + " characters for " + label };
    }
    if (field.type === "integer") {
      const min = BigInt(field.minimum ?? -9223372036854775808n);
      const max = BigInt(field.maximum ?? 9223372036854775807n);
      const integer = /^-?\d{1,19}$/.test(value) ? BigInt(value) : null;
      if (integer === null || integer < min || integer > max)
        return { error: "Enter a whole number from " + min + " to " + max + " for " + label };
      const number = Number(integer);
      if (Number.isSafeInteger(number)) result.set(name, number);
      else if ("rawJSON" in JSON && typeof JSON.rawJSON === "function")
        result.set(name, JSON.rawJSON(integer.toString()));
      else return { error: precisionError };
      continue;
    }
    result.set(
      name,
      field.type === "boolean" ? value === "true" : field.type === "string" ? value : Number(value),
    );
  }
  return { content: JSON.stringify(Object.fromEntries(result)) };
}

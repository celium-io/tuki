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
    if (!value && required) return { error: "Complete all required fields." };
    if (!value) continue;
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

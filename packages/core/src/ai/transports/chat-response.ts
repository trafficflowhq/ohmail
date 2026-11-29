export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type StrictObjectSchema = {
  type: "object";
  additionalProperties: false;
  required: readonly string[];
  properties: Record<string, { type: "string" | "number" | "boolean"; enum?: readonly unknown[] }>;
};

export function validateFinalResult(value: unknown, schema: StrictObjectSchema, what: string): void {
  const invalid = (): never => {
    throw new Error(`${what}: final JSON did not match the required schema`);
  };
  if (!isRecord(value) || schema.type !== "object" || schema.additionalProperties !== false) return invalid();

  const fields = Object.keys(schema.properties);
  const required = new Set(schema.required);
  if (required.size !== schema.required.length
    || fields.length !== schema.required.length
    || fields.some((field) => !required.has(field))) return invalid();

  const actualFields = Object.keys(value);
  if (actualFields.length !== schema.required.length
    || actualFields.some((field) => !required.has(field))
    || schema.required.some((field) => !Object.hasOwn(value, field))) return invalid();

  for (const field of schema.required) {
    const property = schema.properties[field];
    const actual = value[field];
    if (!property) return invalid();
    if (property.type === "string" && typeof actual !== "string") return invalid();
    if (property.type === "number" && (typeof actual !== "number" || !Number.isFinite(actual))) return invalid();
    if (property.type === "boolean" && typeof actual !== "boolean") return invalid();
    if (property.enum && !property.enum.includes(actual)) return invalid();
  }
}

export function responseFormat(name: string, schema: StrictObjectSchema): Record<string, unknown> {
  return { type: "json_schema", json_schema: { name, strict: true, schema } };
}
